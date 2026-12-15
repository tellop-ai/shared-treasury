//! One test for each promise of the treasury: the publish, paying in,
//! proposing, approving, paying out, the readings, and every refusal, each
//! limit exactly on it and one on each side. Test money that goes in and out
//! adds up to the last unit. No test reaches the network or reads a file.
//!
//! The membership contract is a stand-in here (`StandInMembership`): it answers
//! the two calls the treasury makes as the real contract does, and a test sets
//! any wallet's voting power, so the counting is proven for more than one vote
//! each too.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, EnvTestConfig, IssuerFlags, Ledger as _, MockAuth, MockAuthInvoke, StellarAssetIssuer,
    },
    token::{StellarAssetClient, TokenClient},
    Env, IntoVal, InvokeError, Map,
};

// ------------------------------------------------------ the stand-in membership

/// The votes part's refusal of a question about a ledger that is not past yet.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum StandInError {
    FutureLookup = 4100,
}

#[contracttype]
#[derive(Clone)]
enum StandInKey {
    PowerChanges,
}

/// A stand-in for `contracts/membership/`: the same two call names and inputs,
/// the same answers, and the same refusal for a ledger that is not past yet.
#[contract]
pub struct StandInMembership;

#[contractimpl]
impl StandInMembership {
    /// For the tests only: `account` has `votes` voting power from the current ledger on.
    pub fn set_power(e: Env, account: Address, votes: u128) {
        let mut changes = Self::changes(&e);
        changes.push_back((account, e.ledger().sequence(), votes));
        e.storage().instance().set(&StandInKey::PowerChanges, &changes);
    }

    pub fn get_votes_at_checkpoint(e: Env, account: Address, ledger: u32) -> u128 {
        Self::powers_at(&e, ledger).get(account).unwrap_or(0)
    }

    pub fn get_total_supply_at_checkpoint(e: Env, ledger: u32) -> u128 {
        Self::powers_at(&e, ledger).values().iter().sum()
    }

    fn changes(e: &Env) -> Vec<(Address, u32, u128)> {
        e.storage().instance().get(&StandInKey::PowerChanges).unwrap_or(Vec::new(e))
    }

    /// Every wallet's voting power at the end of the past ledger `ledger`.
    fn powers_at(e: &Env, ledger: u32) -> Map<Address, u128> {
        if ledger >= e.ledger().sequence() {
            panic_with_error!(e, StandInError::FutureLookup);
        }
        let mut powers = Map::new(e);
        for (account, since, votes) in Self::changes(e).iter() {
            if since <= ledger {
                powers.set(account, votes);
            }
        }
        powers
    }
}

// ------------------------------------------------------------------ the fixture

/// A test environment that writes no snapshot files.
fn new_env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

/// A clock time in 2026, so "now" is realistic.
const START: u64 = 1_790_000_000;
/// The ledger each test starts in.
const FIRST_LEDGER: u32 = 1_000;
/// Written out here, not taken from the contract, so a change to its constants fails a test.
const DAY: u64 = 24 * 60 * 60;
const THIRTY_DAYS_OF_LEDGERS: u32 = 30 * 17_280;
/// One whole test XLM in its smallest unit.
const XLM: i128 = 10_000_000;
/// The days a proposal stays open in most tests.
const OPEN_DAYS: u32 = 7;

/// One published treasury with a stand-in membership and test money of its
/// own. Every signature is mocked unless a test says otherwise.
struct Fixture {
    e: Env,
    id: Address,
    treasury: TreasuryClient<'static>,
    membership: StandInMembershipClient<'static>,
    money: TokenClient<'static>,
    mint: StellarAssetClient<'static>,
    issuer: StellarAssetIssuer,
}

impl Fixture {
    fn new() -> Self {
        Self::open_for(OPEN_DAYS)
    }

    fn open_for(open_days: u32) -> Self {
        let e = new_env();
        e.ledger().set_timestamp(START);
        e.ledger().set_sequence_number(FIRST_LEDGER);
        let membership_id = e.register(StandInMembership, ());
        let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
        // Registered before any signature is mocked: a constructor that asked for one fails here, as at publish.
        let id = e.register(Treasury, TreasuryArgs::__constructor(&membership_id, &sac.address(), &open_days));
        assert!(e.auths().is_empty());
        e.mock_all_auths();
        Fixture {
            treasury: TreasuryClient::new(&e, &id),
            membership: StandInMembershipClient::new(&e, &membership_id),
            money: TokenClient::new(&e, &sac.address()),
            mint: StellarAssetClient::new(&e, &sac.address()),
            issuer: sac.issuer(),
            id,
            e,
        }
    }

    /// A new wallet that holds `balance` test money.
    fn wallet_with(&self, balance: i128) -> Address {
        let wallet = Address::generate(&self.e);
        if balance > 0 {
            self.mint.mint(&wallet, &balance);
        }
        wallet
    }

    /// A new member with `votes` voting power from the current ledger on.
    fn member(&self, votes: u128) -> Address {
        let member = Address::generate(&self.e);
        self.membership.set_power(&member, &votes);
        member
    }

    /// `count` new members with one vote each, and then the next ledger, where they count.
    fn members(&self, count: u32) -> std::vec::Vec<Address> {
        let members = (0..count).map(|_| self.member(1)).collect();
        self.next_ledger();
        members
    }

    /// The network's next ledger: one more, five seconds later.
    fn next_ledger(&self) {
        let sequence = self.e.ledger().sequence();
        self.e.ledger().set_sequence_number(sequence + 1);
        self.e.ledger().set_timestamp(self.e.ledger().timestamp() + 5);
    }

    /// Puts `amount` test money into the treasury from a new wallet.
    fn fill(&self, amount: i128) {
        self.treasury.pay_in(&self.wallet_with(amount), &amount);
    }

    /// `proposer` proposes paying `amount` to a new wallet: the proposal's number and that wallet.
    fn propose(&self, proposer: &Address, amount: i128) -> (u32, Address) {
        let receiver = Address::generate(&self.e);
        let id = self.treasury.propose(proposer, &receiver, &amount, &self.text("New chairs for the hall"));
        (id, receiver)
    }

    fn text(&self, value: &str) -> String {
        String::from_str(&self.e, value)
    }

    fn held_by(&self, who: &Address) -> i128 {
        self.money.balance(who)
    }

    fn in_treasury(&self) -> i128 {
        self.money.balance(&self.id)
    }
}

// ----------------------------------------------------------------- publishing

#[test]
fn t01_publish_asks_no_signature_and_stores_its_values() {
    // `Fixture` registers the treasury before any signature is mocked, and checks that none was asked.
    let f = Fixture::new();
    let summary = f.treasury.summary();
    assert_eq!(summary.membership, f.membership.address);
    assert_eq!(summary.money_contract, f.money.address);
    assert_eq!(summary.open_days, OPEN_DAYS);
    assert_eq!(summary.balance, 0);
    assert_eq!(summary.proposals, 0);
    assert_eq!(f.treasury.latest(&10).len(), 0);
}

#[test]
fn t02_a_proposal_may_stay_open_from_one_day_to_thirty() {
    // The two limits, and the day inside each of them. Zero and thirty-one are the next two tests.
    for open_days in [1, 2, 29, 30] {
        assert_eq!(Fixture::open_for(open_days).treasury.summary().open_days, open_days);
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #910)")]
fn t03_zero_open_days_are_refused_at_publish() {
    Fixture::open_for(0);
}

#[test]
#[should_panic(expected = "Error(Contract, #910)")]
fn t04_thirty_one_open_days_are_refused_at_publish() {
    Fixture::open_for(31);
}

// ------------------------------------------------------------------ paying in

#[test]
fn t05_anyone_pays_test_money_in_and_it_adds_up_to_the_last_unit() {
    let f = Fixture::new();
    let ada = f.wallet_with(100 * XLM);
    f.treasury.pay_in(&ada, &(30 * XLM + 1));
    assert_eq!(f.held_by(&ada), 70 * XLM - 1);
    assert_eq!(f.in_treasury(), 30 * XLM + 1);
    assert_eq!(f.treasury.summary().balance, 30 * XLM + 1);
    // A second payer adds to it; neither needs a membership.
    let bo = f.wallet_with(5 * XLM);
    f.treasury.pay_in(&bo, &(5 * XLM));
    assert_eq!(f.held_by(&bo), 0);
    assert_eq!(f.in_treasury(), 35 * XLM + 1);
    // Nothing was made or lost on the way.
    assert_eq!(f.held_by(&ada) + f.held_by(&bo) + f.in_treasury(), 105 * XLM);
}

#[test]
fn t06_the_smallest_amount_is_paid_in_and_zero_or_less_is_refused() {
    let f = Fixture::new();
    let ada = f.wallet_with(XLM);
    assert_eq!(f.treasury.try_pay_in(&ada, &0), Err(Ok(Error::AmountNotPositive)));
    assert_eq!(f.treasury.try_pay_in(&ada, &-1), Err(Ok(Error::AmountNotPositive)));
    assert_eq!(f.in_treasury(), 0);
    f.treasury.pay_in(&ada, &1);
    assert_eq!((f.held_by(&ada), f.in_treasury()), (XLM - 1, 1));
}

#[test]
fn t07_a_wallet_pays_in_all_it_holds_and_not_one_unit_more() {
    let f = Fixture::new();
    let ada = f.wallet_with(10 * XLM);
    // One unit more than the wallet holds.
    assert_eq!(f.treasury.try_pay_in(&ada, &(10 * XLM + 1)), Err(Ok(Error::NotEnoughTestMoney)));
    assert_eq!((f.held_by(&ada), f.in_treasury()), (10 * XLM, 0));
    // One unit less, then the last unit: exactly all of it.
    f.treasury.pay_in(&ada, &(10 * XLM - 1));
    f.treasury.pay_in(&ada, &1);
    assert_eq!((f.held_by(&ada), f.in_treasury()), (0, 10 * XLM));
    // A wallet with nothing cannot pay anything in.
    assert_eq!(f.treasury.try_pay_in(&ada, &1), Err(Ok(Error::NotEnoughTestMoney)));
}

#[test]
fn t08_only_the_payer_signs_a_pay_in() {
    let f = Fixture::new();
    let ada = f.wallet_with(10 * XLM);
    let mallory = f.wallet_with(XLM);
    let amount = 4 * XLM;
    let pay_in_signed_by = |signer: &Address| -> bool {
        f.treasury
            .mock_auths(&[MockAuth {
                address: signer,
                invoke: &MockAuthInvoke {
                    contract: &f.id,
                    fn_name: "pay_in",
                    args: (ada.clone(), amount).into_val(&f.e),
                    // The payer's signature covers the move of their own money inside the call.
                    sub_invokes: &[MockAuthInvoke {
                        contract: &f.money.address,
                        fn_name: "transfer",
                        args: (ada.clone(), f.id.clone(), amount).into_val(&f.e),
                        sub_invokes: &[],
                    }],
                },
            }])
            .try_pay_in(&ada, &amount)
            .is_ok()
    };
    // Signed by nobody, and by another wallet: ada's money stays.
    assert!(f.treasury.mock_auths(&[]).try_pay_in(&ada, &amount).is_err());
    assert!(!pay_in_signed_by(&mallory));
    assert_eq!((f.held_by(&ada), f.in_treasury()), (10 * XLM, 0));
    // Signed by ada.
    assert!(pay_in_signed_by(&ada));
    assert_eq!((f.held_by(&ada), f.in_treasury()), (6 * XLM, 4 * XLM));
}

#[test]
fn t09_test_money_sent_straight_to_the_treasury_counts_too() {
    let f = Fixture::new();
    let ada = f.wallet_with(3 * XLM);
    f.money.transfer(&ada, &f.id, &(2 * XLM));
    assert_eq!(f.treasury.summary().balance, 2 * XLM);
}

// ------------------------------------------------------------------ proposing

#[test]
fn t10_a_member_proposes_a_payment_and_the_proposal_keeps_the_moment() {
    let f = Fixture::new();
    let ada = f.member(1);
    f.member(1);
    f.member(1);
    f.next_ledger();
    let receiver = Address::generate(&f.e);
    let reason = f.text("Paint for the meeting room");
    let id = f.treasury.propose(&ada, &receiver, &(12 * XLM), &reason);
    assert_eq!(id, 1);
    let made_at = START + 5;
    assert_eq!(
        f.treasury.proposal(&1),
        PaymentProposal {
            id: 1,
            proposer: ada.clone(),
            receiver,
            amount: 12 * XLM,
            reason,
            made_at,
            closes_at: made_at + 7 * DAY,
            // The ledger just before the proposal, and the three votes that existed in it.
            power_ledger: FIRST_LEDGER,
            total_power: 3,
            approved_power: 0,
            paid: false,
        }
    );
    // The next proposal takes the next number. Proposing does not approve.
    assert_eq!(f.propose(&ada, XLM).0, 2);
    assert_eq!(f.treasury.summary().proposals, 2);
    assert_eq!(f.treasury.standing(&1, &ada), MemberStanding { power: 1, approved: false });
}

#[test]
fn t11_the_days_a_proposal_stays_open_come_from_the_publish_value() {
    for open_days in [1, 30] {
        let f = Fixture::open_for(open_days);
        let ada = f.members(1).remove(0);
        let (id, _) = f.propose(&ada, XLM);
        let proposal = f.treasury.proposal(&id);
        assert_eq!(proposal.closes_at - proposal.made_at, open_days as u64 * DAY);
    }
}

#[test]
fn t12_only_a_wallet_that_was_a_member_one_ledger_before_proposes() {
    let f = Fixture::new();
    f.members(2);
    let stranger = Address::generate(&f.e);
    let receiver = Address::generate(&f.e);
    let reason = f.text("A gift");
    assert_eq!(f.treasury.try_propose(&stranger, &receiver, &XLM, &reason), Err(Ok(Error::NotAMember)));
    // A membership given in this very ledger does not count yet.
    let cy = f.member(1);
    assert_eq!(f.treasury.try_propose(&cy, &receiver, &XLM, &reason), Err(Ok(Error::NotAMember)));
    assert_eq!(f.treasury.summary().proposals, 0);
    // One ledger later it does, and so does its vote in the total.
    f.next_ledger();
    assert_eq!(f.treasury.propose(&cy, &receiver, &XLM, &reason), 1);
    assert_eq!(f.treasury.proposal(&1).total_power, 3);
}

#[test]
fn t13_the_smallest_amount_is_proposed_and_zero_or_less_is_refused() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    let receiver = Address::generate(&f.e);
    let reason = f.text("Stamps");
    assert_eq!(f.treasury.try_propose(&ada, &receiver, &0, &reason), Err(Ok(Error::AmountNotPositive)));
    assert_eq!(f.treasury.try_propose(&ada, &receiver, &-1, &reason), Err(Ok(Error::AmountNotPositive)));
    assert_eq!(f.treasury.propose(&ada, &receiver, &1, &reason), 1);
    // More than the treasury holds may be proposed: the money can still come in.
    assert_eq!(f.treasury.propose(&ada, &receiver, &(1_000 * XLM), &reason), 2);
}

#[test]
fn t14_a_reason_is_one_to_one_hundred_and_sixty_bytes() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    let receiver = Address::generate(&f.e);
    let propose = |reason: &str| f.treasury.try_propose(&ada, &receiver, &XLM, &f.text(reason));
    assert_eq!(propose(""), Err(Ok(Error::ReasonLengthWrong)));
    assert_eq!(propose("x"), Ok(Ok(1)));
    assert_eq!(propose("xx"), Ok(Ok(2)));
    assert_eq!(propose(&"x".repeat(159)), Ok(Ok(3)));
    assert_eq!(propose(&"x".repeat(160)), Ok(Ok(4)));
    assert_eq!(propose(&"x".repeat(161)), Err(Ok(Error::ReasonLengthWrong)));
    // A Turkish letter such as "ş" takes two bytes: eighty fit, eighty-one do not.
    assert_eq!(propose(&"ş".repeat(80)), Ok(Ok(5)));
    assert_eq!(propose(&"ş".repeat(81)), Err(Ok(Error::ReasonLengthWrong)));
    assert_eq!(f.treasury.summary().proposals, 5);
}

#[test]
fn t36_a_reason_is_plain_text_on_one_line() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    let receiver = Address::generate(&f.e);
    let propose = |reason: &[u8]| f.treasury.try_propose(&ada, &receiver, &XLM, &String::from_bytes(&f.e, reason));
    let refused = Err(Ok(Error::ReasonNotText));
    // Bytes that are no letters at all, at the longest length and at the shortest.
    assert_eq!(propose(&[0xff; 160]), refused);
    assert_eq!(propose(&[0xff]), refused);
    // A letter cut in half: "ş" is the two bytes c5 9f, and the first alone is not text.
    assert_eq!(propose("ş".as_bytes()), Ok(Ok(1)));
    assert_eq!(propose(&[b'a', 0xc5]), refused);
    // A line break, a tab and an empty byte are control characters: a reason is one line of words.
    assert_eq!(propose(b"a\nb"), refused);
    assert_eq!(propose(b"a\tb"), refused);
    assert_eq!(propose(b"a\0b"), refused);
    // The edges of the control characters: 1f is one and a space (20) is not; "~" (7e) is not and 7f is one.
    assert_eq!(propose(&[b'a', 0x1f]), refused);
    assert_eq!(propose(&[b'a', 0x20]), Ok(Ok(2)));
    assert_eq!(propose(&[b'a', 0x7e]), Ok(Ok(3)));
    assert_eq!(propose(&[b'a', 0x7f]), refused);
    // The second group of control characters ends at c2 9f; c2 a0 is a space that does not break.
    assert_eq!(propose(&[b'a', 0xc2, 0x80]), refused);
    assert_eq!(propose(&[b'a', 0xc2, 0x9f]), refused);
    assert_eq!(propose(&[b'a', 0xc2, 0xa0]), Ok(Ok(4)));
    // Ordinary words in any language are text, at the longest length too.
    assert_eq!(propose("Çay ve şeker, üç kişi için: 12,5".as_bytes()), Ok(Ok(5)));
    assert_eq!(propose("ş".repeat(80).as_bytes()), Ok(Ok(6)));
    // A refused reason made no proposal.
    assert_eq!(f.treasury.summary().proposals, 6);
    assert_eq!(f.treasury.latest(&10).len(), 6);
}

#[test]
fn t15_only_the_proposer_signs_a_proposal() {
    let f = Fixture::new();
    let members = f.members(2);
    let (ada, bo) = (&members[0], &members[1]);
    let receiver = Address::generate(&f.e);
    let reason = f.text("Books");
    let propose_signed_by = |signer: &Address| -> bool {
        f.treasury
            .mock_auths(&[MockAuth {
                address: signer,
                invoke: &MockAuthInvoke {
                    contract: &f.id,
                    fn_name: "propose",
                    args: (ada.clone(), receiver.clone(), XLM, reason.clone()).into_val(&f.e),
                    sub_invokes: &[],
                },
            }])
            .try_propose(ada, &receiver, &XLM, &reason)
            .is_ok()
    };
    assert!(f.treasury.mock_auths(&[]).try_propose(ada, &receiver, &XLM, &reason).is_err());
    // Another member cannot propose in ada's name.
    assert!(!propose_signed_by(bo));
    assert_eq!(f.treasury.summary().proposals, 0);
    assert!(propose_signed_by(ada));
    assert_eq!(f.treasury.proposal(&1).proposer, *ada);
}

// ------------------------------------------------------------------ approving

#[test]
fn t16_members_approve_a_proposal_and_their_voting_power_adds_up() {
    let f = Fixture::new();
    let members = f.members(3);
    let (id, _) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[0], &id);
    assert_eq!(f.treasury.proposal(&id).approved_power, 1);
    assert_eq!(f.treasury.standing(&id, &members[0]), MemberStanding { power: 1, approved: true });
    assert_eq!(f.treasury.standing(&id, &members[1]), MemberStanding { power: 1, approved: false });
    // Many ledgers later a second member approves: the proposal still counts the moment it was made.
    for _ in 0..20 {
        f.next_ledger();
    }
    f.treasury.approve(&members[1], &id);
    assert_eq!(f.treasury.proposal(&id).approved_power, 2);
    assert_eq!(f.treasury.proposal(&id).total_power, 3);
}

#[test]
fn t17_a_member_approves_a_proposal_once() {
    let f = Fixture::new();
    let members = f.members(3);
    let (id, _) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[1], &id);
    assert_eq!(f.treasury.try_approve(&members[1], &id), Err(Ok(Error::AlreadyApproved)));
    assert_eq!(f.treasury.proposal(&id).approved_power, 1);
    // The same member still approves another proposal.
    let (other, _) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[1], &other);
    assert_eq!(f.treasury.proposal(&other).approved_power, 1);
}

#[test]
fn t18_a_membership_given_after_a_proposal_does_not_count_for_it() {
    let f = Fixture::new();
    let members = f.members(2);
    let (early, _) = f.propose(&members[0], XLM);
    // A wallet with no membership at all cannot approve.
    let stranger = Address::generate(&f.e);
    assert_eq!(f.treasury.try_approve(&stranger, &early), Err(Ok(Error::NoPowerForProposal)));
    // A new member joins in the proposal's own ledger, and another one later.
    let same_ledger = f.member(1);
    f.next_ledger();
    let later = f.member(1);
    f.next_ledger();
    for late in [&same_ledger, &later] {
        assert_eq!(f.treasury.try_approve(late, &early), Err(Ok(Error::NoPowerForProposal)));
        assert_eq!(f.treasury.standing(&early, late), MemberStanding { power: 0, approved: false });
    }
    // The newcomers did not raise the bar either: two votes existed then, and two still count.
    assert_eq!(f.treasury.proposal(&early).total_power, 2);
    assert_eq!(f.treasury.proposal(&early).approved_power, 0);
    // For a proposal made now, all four count.
    let (now, _) = f.propose(&later, XLM);
    assert_eq!(f.treasury.proposal(&now).total_power, 4);
    f.treasury.approve(&same_ledger, &now);
    f.treasury.approve(&later, &now);
    assert_eq!(f.treasury.proposal(&now).approved_power, 2);
}

#[test]
fn t19_an_approval_weighs_the_power_the_member_had_when_the_proposal_was_made() {
    let f = Fixture::new();
    let ada = f.member(3);
    let bo = f.member(2);
    f.next_ledger();
    let (id, _) = f.propose(&ada, XLM);
    // Afterwards ada's power grows and bo's is gone: neither changes this proposal.
    f.next_ledger();
    f.membership.set_power(&ada, &10);
    f.membership.set_power(&bo, &0);
    f.next_ledger();
    f.treasury.approve(&ada, &id);
    assert_eq!(f.treasury.proposal(&id).approved_power, 3);
    f.treasury.approve(&bo, &id);
    assert_eq!(f.treasury.proposal(&id).approved_power, 5);
    assert_eq!(f.treasury.proposal(&id).total_power, 5);
    // A proposal made now counts the new powers.
    let (now, _) = f.propose(&ada, XLM);
    assert_eq!(f.treasury.proposal(&now).total_power, 10);
    assert_eq!(f.treasury.try_approve(&bo, &now), Err(Ok(Error::NoPowerForProposal)));
}

#[test]
fn t20_a_number_that_no_proposal_has_is_refused_everywhere() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    f.propose(&ada, XLM);
    // 0 is below the first proposal's number and 2 is one past the last.
    for id in [0, 2] {
        assert_eq!(f.treasury.try_approve(&ada, &id), Err(Ok(Error::NoSuchProposal)));
        assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NoSuchProposal)));
        assert_eq!(f.treasury.try_proposal(&id), Err(Ok(Error::NoSuchProposal)));
        assert_eq!(f.treasury.try_standing(&id, &ada), Err(Ok(Error::NoSuchProposal)));
    }
    assert_eq!(f.treasury.proposal(&1).id, 1);
}

#[test]
fn t21_a_proposal_is_approved_until_its_last_second_and_not_after() {
    let f = Fixture::new();
    let members = f.members(3);
    let (id, _) = f.propose(&members[0], XLM);
    let closes_at = f.treasury.proposal(&id).closes_at;
    // One second before the end.
    f.e.ledger().set_timestamp(closes_at - 1);
    f.treasury.approve(&members[0], &id);
    // Exactly at the end, and one second after.
    f.e.ledger().set_timestamp(closes_at);
    assert_eq!(f.treasury.try_approve(&members[1], &id), Err(Ok(Error::ProposalEnded)));
    f.e.ledger().set_timestamp(closes_at + 1);
    assert_eq!(f.treasury.try_approve(&members[2], &id), Err(Ok(Error::ProposalEnded)));
    assert_eq!(f.treasury.proposal(&id).approved_power, 1);
}

#[test]
fn t22_only_the_member_signs_their_approval() {
    let f = Fixture::new();
    let members = f.members(2);
    let (ada, bo) = (&members[0], &members[1]);
    let (id, _) = f.propose(ada, XLM);
    let approve_signed_by = |signer: &Address| -> bool {
        f.treasury
            .mock_auths(&[MockAuth {
                address: signer,
                invoke: &MockAuthInvoke {
                    contract: &f.id,
                    fn_name: "approve",
                    args: (bo.clone(), id).into_val(&f.e),
                    sub_invokes: &[],
                },
            }])
            .try_approve(bo, &id)
            .is_ok()
    };
    assert!(f.treasury.mock_auths(&[]).try_approve(bo, &id).is_err());
    // The proposer cannot approve in another member's name.
    assert!(!approve_signed_by(ada));
    assert_eq!(f.treasury.proposal(&id).approved_power, 0);
    assert!(approve_signed_by(bo));
    assert_eq!(f.treasury.standing(&id, bo), MemberStanding { power: 1, approved: true });
}

// ----------------------------------------------------------------- paying out

#[test]
fn t23_with_four_votes_two_approvals_are_not_enough_and_three_are() {
    let f = Fixture::new();
    f.fill(10 * XLM);
    let members = f.members(4);
    let (id, receiver) = f.propose(&members[0], 10 * XLM);
    // No approval, one, and two: exactly half is not more than half.
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughApprovals)));
    f.treasury.approve(&members[0], &id);
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughApprovals)));
    f.treasury.approve(&members[1], &id);
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughApprovals)));
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (10 * XLM, 0));
    // The third approval passes half.
    f.treasury.approve(&members[2], &id);
    f.treasury.pay_out(&id);
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (0, 10 * XLM));
    assert!(f.treasury.proposal(&id).paid);
}

#[test]
fn t24_with_five_votes_two_approvals_are_not_enough_and_three_are() {
    let f = Fixture::new();
    f.fill(XLM);
    let members = f.members(5);
    let (id, receiver) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[3], &id);
    f.treasury.approve(&members[4], &id);
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughApprovals)));
    f.treasury.approve(&members[1], &id);
    f.treasury.pay_out(&id);
    assert_eq!(f.held_by(&receiver), XLM);
}

#[test]
fn t25_voting_power_is_weighed_not_wallets_counted() {
    let f = Fixture::new();
    f.fill(2 * XLM);
    let big = f.member(5);
    let middle = f.member(3);
    let small = f.member(1);
    let other_small = f.member(1);
    f.next_ledger();
    // Ten votes in all. Two wallets with four votes together are below half.
    let (first, _) = f.propose(&big, XLM);
    f.treasury.approve(&middle, &first);
    f.treasury.approve(&small, &first);
    assert_eq!(f.treasury.try_pay_out(&first), Err(Ok(Error::NotEnoughApprovals)));
    // One more vote makes five: exactly half, still not enough. The sixth passes it.
    f.treasury.approve(&other_small, &first);
    assert_eq!(f.treasury.proposal(&first).approved_power, 5);
    assert_eq!(f.treasury.try_pay_out(&first), Err(Ok(Error::NotEnoughApprovals)));
    // On a second proposal one wallet with five votes and one with a single vote are enough.
    let (second, receiver) = f.propose(&big, XLM);
    f.treasury.approve(&big, &second);
    assert_eq!(f.treasury.try_pay_out(&second), Err(Ok(Error::NotEnoughApprovals)));
    f.treasury.approve(&small, &second);
    f.treasury.pay_out(&second);
    assert_eq!(f.held_by(&receiver), XLM);
}

#[test]
fn t26_a_single_member_approves_alone() {
    let f = Fixture::new();
    f.fill(XLM);
    let ada = f.members(1).remove(0);
    let (id, receiver) = f.propose(&ada, XLM);
    // Proposing is not approving: the proposer approves like everyone else.
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughApprovals)));
    f.treasury.approve(&ada, &id);
    f.treasury.pay_out(&id);
    assert_eq!(f.held_by(&receiver), XLM);
}

#[test]
fn t27_a_pay_out_moves_exactly_the_amount_and_nothing_is_made_or_lost() {
    let f = Fixture::new();
    let payer = f.wallet_with(50 * XLM);
    f.treasury.pay_in(&payer, &(40 * XLM + 3));
    let members = f.members(3);
    let (id, receiver) = f.propose(&members[0], 15 * XLM + 2);
    f.treasury.approve(&members[0], &id);
    f.treasury.approve(&members[1], &id);
    f.treasury.pay_out(&id);
    assert_eq!(f.held_by(&receiver), 15 * XLM + 2);
    assert_eq!(f.in_treasury(), 25 * XLM + 1);
    assert_eq!(f.treasury.summary().balance, 25 * XLM + 1);
    assert_eq!(f.held_by(&payer), 10 * XLM - 3);
    // The proposer and the approvers got nothing, and every unit is still somewhere.
    assert_eq!(members.iter().map(|member| f.held_by(member)).sum::<i128>(), 0);
    assert_eq!(f.held_by(&payer) + f.in_treasury() + f.held_by(&receiver), 50 * XLM);
}

#[test]
fn t28_a_proposal_is_paid_out_once() {
    let f = Fixture::new();
    f.fill(10 * XLM);
    let members = f.members(3);
    let (id, receiver) = f.propose(&members[0], 4 * XLM);
    f.treasury.approve(&members[0], &id);
    f.treasury.approve(&members[1], &id);
    f.treasury.pay_out(&id);
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::AlreadyPaid)));
    // A late approval is refused too, and the money moved once only.
    assert_eq!(f.treasury.try_approve(&members[2], &id), Err(Ok(Error::AlreadyPaid)));
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (6 * XLM, 4 * XLM));
    // Long after its days are over it still reads as paid, not as ended.
    f.e.ledger().set_timestamp(f.treasury.proposal(&id).closes_at + DAY);
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::AlreadyPaid)));
}

#[test]
fn t29_anyone_carries_out_an_approved_payment_with_no_signature_asked() {
    let f = Fixture::new();
    f.fill(XLM);
    let members = f.members(1);
    let (id, receiver) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[0], &id);
    // No signature is mocked for this call: the treasury itself moves its own money.
    f.treasury.mock_auths(&[]).pay_out(&id);
    assert!(f.e.auths().is_empty());
    assert_eq!(f.held_by(&receiver), XLM);
}

#[test]
fn t30_an_approved_proposal_ends_unused_when_its_days_are_over() {
    let f = Fixture::new();
    f.fill(2 * XLM);
    let members = f.members(1);
    let (late, late_receiver) = f.propose(&members[0], XLM);
    let (in_time, in_time_receiver) = f.propose(&members[0], XLM);
    f.treasury.approve(&members[0], &late);
    f.treasury.approve(&members[0], &in_time);
    let closes_at = f.treasury.proposal(&late).closes_at;
    // One second before the end the payment still goes.
    f.e.ledger().set_timestamp(closes_at - 1);
    f.treasury.pay_out(&in_time);
    assert_eq!(f.held_by(&in_time_receiver), XLM);
    // Exactly at the end, and after it, the other one is over: its money stays in the treasury.
    for now in [closes_at, closes_at + 1] {
        f.e.ledger().set_timestamp(now);
        assert_eq!(f.treasury.try_pay_out(&late), Err(Ok(Error::ProposalEnded)));
    }
    assert_eq!((f.in_treasury(), f.held_by(&late_receiver)), (XLM, 0));
    assert!(!f.treasury.proposal(&late).paid);
}

#[test]
fn t31_a_payment_waits_until_the_treasury_holds_all_of_it() {
    let f = Fixture::new();
    f.fill(5 * XLM - 1);
    let members = f.members(1);
    let (id, receiver) = f.propose(&members[0], 5 * XLM);
    f.treasury.approve(&members[0], &id);
    // One unit short: refused, and the proposal is still open and approved.
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::NotEnoughInTreasury)));
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (5 * XLM - 1, 0));
    assert!(!f.treasury.proposal(&id).paid);
    // The missing unit comes in: exactly enough, and the treasury is empty afterwards.
    f.fill(1);
    f.treasury.pay_out(&id);
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (0, 5 * XLM));
}

#[test]
fn t32_two_approved_proposals_cannot_spend_the_same_money() {
    let f = Fixture::new();
    f.fill(3 * XLM);
    let members = f.members(1);
    let (first, _) = f.propose(&members[0], 2 * XLM);
    let (second, _) = f.propose(&members[0], 2 * XLM);
    f.treasury.approve(&members[0], &first);
    f.treasury.approve(&members[0], &second);
    f.treasury.pay_out(&second);
    assert_eq!(f.treasury.try_pay_out(&first), Err(Ok(Error::NotEnoughInTreasury)));
    assert_eq!(f.in_treasury(), XLM);
}

// ------------------------------------------------------------------- readings

#[test]
fn t33_the_newest_proposals_come_first_and_never_more_than_ten() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    let ids = |count: u32| -> std::vec::Vec<u32> { f.treasury.latest(&count).iter().map(|proposal| proposal.id).collect() };
    assert!(ids(10).is_empty());
    for _ in 0..3 {
        f.propose(&ada, XLM);
    }
    // Fewer proposals than asked for: all of them. None asked for: none.
    assert_eq!(ids(10), std::vec![3, 2, 1]);
    assert_eq!(ids(2), std::vec![3, 2]);
    assert!(ids(0).is_empty());
    for _ in 3..11 {
        f.propose(&ada, XLM);
    }
    // Eleven proposals: nine, ten, and still ten when eleven are asked for.
    assert_eq!(ids(9), std::vec![11, 10, 9, 8, 7, 6, 5, 4, 3]);
    assert_eq!(ids(10), std::vec![11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    assert_eq!(ids(11), std::vec![11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    // Each one in the list is the proposal as it stands.
    f.treasury.approve(&ada, &11);
    assert_eq!(f.treasury.latest(&1).get(0), Some(f.treasury.proposal(&11)));
    assert_eq!(f.treasury.latest(&1).get(0).unwrap().approved_power, 1);
}

#[test]
fn t37_older_proposals_are_read_before_a_number_ten_at_a_time() {
    let f = Fixture::new();
    let ada = f.members(1).remove(0);
    let ids = |id: u32, count: u32| -> std::vec::Vec<u32> { f.treasury.before(&id, &count).iter().map(|proposal| proposal.id).collect() };
    // No proposal yet: nothing is before any number.
    assert!(ids(1, 10).is_empty());
    assert!(ids(5, 10).is_empty());
    for _ in 0..23 {
        f.propose(&ada, XLM);
    }
    // The page reads the newest ten, then asks for those before the oldest it shows, and again.
    assert_eq!(f.treasury.latest(&10).last().unwrap().id, 14);
    assert_eq!(ids(14, 10), std::vec![13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    assert_eq!(ids(4, 10), std::vec![3, 2, 1]);
    // Nothing is before the first proposal, and no proposal has the number 0.
    assert!(ids(1, 10).is_empty());
    assert!(ids(0, 10).is_empty());
    assert_eq!(ids(2, 10), std::vec![1]);
    // At most `count`, and never more than ten: nine, ten, and still ten when eleven are asked for.
    assert!(ids(14, 0).is_empty());
    assert_eq!(ids(14, 9).len(), 9);
    assert_eq!(ids(14, 10).len(), 10);
    assert_eq!(ids(14, 11).len(), 10);
    // Before the newest proposal, before a number just above it, and before a number far above: never the number itself.
    assert_eq!(ids(23, 3), std::vec![22, 21, 20]);
    assert_eq!(ids(24, 3), std::vec![23, 22, 21]);
    assert_eq!(ids(u32::MAX, 3), std::vec![23, 22, 21]);
    // An old proposal read this way is the proposal as it stands, and it is still approved and paid by its number.
    f.fill(XLM);
    f.treasury.approve(&ada, &2);
    assert_eq!(f.treasury.before(&3, &1).get(0), Some(f.treasury.proposal(&2)));
    assert_eq!(f.treasury.before(&3, &1).get(0).unwrap().approved_power, 1);
    f.treasury.pay_out(&2);
    assert!(f.treasury.before(&3, &1).get(0).unwrap().paid);
}

// --------------------------------------------------------------- staying alive

#[test]
fn t34_every_write_keeps_its_records_alive_for_thirty_days() {
    let f = Fixture::new();
    let instance_ttl = || f.e.as_contract(&f.id, || f.e.storage().instance().get_ttl());
    let record_ttl = |key: DataKey| f.e.as_contract(&f.id, || f.e.storage().persistent().get_ttl(&key));
    // The publish itself starts the treasury's own record at thirty days.
    assert_eq!(instance_ttl(), THIRTY_DAYS_OF_LEDGERS);
    let members = f.members(2);
    let (ada, bo) = (&members[0], &members[1]);
    let (id, _) = f.propose(ada, XLM);
    f.treasury.approve(ada, &id);
    assert_eq!(record_ttl(DataKey::TreasuryProposal(id)), THIRTY_DAYS_OF_LEDGERS);
    assert_eq!(record_ttl(DataKey::TreasuryApproval(id, ada.clone())), THIRTY_DAYS_OF_LEDGERS);
    // Two days of ledgers later, two days of each lifetime are used.
    let two_days = 2 * 17_280;
    f.e.ledger().set_sequence_number(f.e.ledger().sequence() + two_days);
    assert_eq!(record_ttl(DataKey::TreasuryProposal(id)), THIRTY_DAYS_OF_LEDGERS - two_days);
    // The treasury's own record was last topped up at the publish, one ledger before the proposal.
    assert_eq!(instance_ttl(), THIRTY_DAYS_OF_LEDGERS - two_days - 1);
    // A second approval writes the proposal and its own record, and tops each up to thirty days,
    // the treasury's own record too. The first approval was not written again, so it was not topped up.
    f.treasury.approve(bo, &id);
    assert_eq!(record_ttl(DataKey::TreasuryProposal(id)), THIRTY_DAYS_OF_LEDGERS);
    assert_eq!(record_ttl(DataKey::TreasuryApproval(id, bo.clone())), THIRTY_DAYS_OF_LEDGERS);
    assert_eq!(record_ttl(DataKey::TreasuryApproval(id, ada.clone())), THIRTY_DAYS_OF_LEDGERS - two_days);
    assert_eq!(instance_ttl(), THIRTY_DAYS_OF_LEDGERS);
    // A pay-in and a pay-out are writes too.
    f.e.ledger().set_sequence_number(f.e.ledger().sequence() + two_days);
    f.fill(XLM);
    assert_eq!(instance_ttl(), THIRTY_DAYS_OF_LEDGERS);
    f.e.ledger().set_sequence_number(f.e.ledger().sequence() + two_days);
    f.treasury.pay_out(&id);
    assert_eq!(instance_ttl(), THIRTY_DAYS_OF_LEDGERS);
    assert_eq!(record_ttl(DataKey::TreasuryProposal(id)), THIRTY_DAYS_OF_LEDGERS);
}

// ------------------------------------------------- a payment that cannot arrive

#[test]
fn t35_a_pay_out_the_receiver_cannot_take_changes_nothing_and_can_be_tried_again() {
    let f = Fixture::new();
    f.fill(3 * XLM);
    let members = f.members(1);
    let (id, receiver) = f.propose(&members[0], 3 * XLM);
    f.treasury.approve(&members[0], &id);
    // The test money refuses to pay this receiver, as it refuses a wallet that cannot receive yet.
    // Its own refusal (number 11 here) comes back, not one of the treasury's.
    f.issuer.set_flag(IssuerFlags::RevocableFlag);
    f.mint.set_authorized(&receiver, &false);
    let refused = Err(Err(InvokeError::Contract(11)));
    assert_eq!(f.treasury.try_pay_out(&id), refused);
    // The whole call was undone, the paid mark written before the transfer included.
    assert!(!f.treasury.proposal(&id).paid);
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (3 * XLM, 0));
    // A second try fails the same way, not with `AlreadyPaid`.
    assert_eq!(f.treasury.try_pay_out(&id), refused);
    // Once the receiver can take test money, the same proposal pays in full, once.
    f.mint.set_authorized(&receiver, &true);
    f.treasury.pay_out(&id);
    assert_eq!((f.in_treasury(), f.held_by(&receiver)), (0, 3 * XLM));
    assert_eq!(f.treasury.try_pay_out(&id), Err(Ok(Error::AlreadyPaid)));
}
