//! One test for each promise of the membership contract: the publish, the
//! owner's give, the voting power it leaves in each ledger, and every refusal,
//! each limit exactly on it and one on each side. No test reaches the network
//! or reads a file.
extern crate std;

use super::*;
use soroban_sdk::{
    contractclient,
    testutils::{storage::Instance as _, Address as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    vec, Env, Event as _, IntoVal, Symbol, Val,
};
use stellar_governance::votes::{DelegateChanged, DelegateVotesChanged};
use stellar_tokens::fungible::Mint;

/// A test environment that writes no snapshot files.
fn new_env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

/// A refusal's number, as a call answers it.
fn refusal(code: u32) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(code)
}

/// OpenZeppelin's refusals that these tests meet.
const EXCEEDED_CAP: u32 = 106;
const FUTURE_LOOKUP: u32 = 4100;

/// Written out here, not taken from the contract, so a change to its constants fails a test.
const MOST: u32 = 50;
const THIRTY_DAYS: u32 = 30 * 17_280;
/// The ledger each test starts in. The network counts ledgers up from 1, about one every five seconds.
const START: u32 = 1_000;

/// One published contract in ledger `START`. No signature is mocked unless a test asks for it.
struct Fixture {
    e: Env,
    owner: Address,
    id: Address,
    membership: MembershipClient<'static>,
}

impl Fixture {
    fn new() -> Self {
        let e = new_env();
        e.ledger().set_sequence_number(START);
        let owner = Address::generate(&e);
        // Registered first: a constructor that asked for a signature fails here, as at publish.
        let id = e.register(Membership, MembershipArgs::__constructor(&owner));
        let membership = MembershipClient::new(&e, &id);
        Fixture { e, owner, id, membership }
    }

    /// `give(to)` with exactly `signer`'s signature for it: whether it went through.
    fn give_signed_by(&self, signer: &Address, to: &Address) -> bool {
        self.membership
            .mock_auths(&[MockAuth {
                address: signer,
                invoke: &MockAuthInvoke {
                    contract: &self.id,
                    fn_name: "give",
                    args: (to.clone(),).into_val(&self.e),
                    sub_invokes: &[],
                },
            }])
            .try_give(to)
            .is_ok()
    }

    /// A new wallet the owner gave a membership, in the current ledger.
    fn new_member(&self) -> Address {
        let member = Address::generate(&self.e);
        assert!(self.give_signed_by(&self.owner.clone(), &member));
        member
    }

    /// Moves to ledger `sequence`.
    fn at_ledger(&self, sequence: u32) {
        self.e.ledger().set_sequence_number(sequence);
    }

    fn members(&self) -> u32 {
        self.membership.summary().members
    }

    fn instance_ttl(&self) -> u32 {
        self.e.as_contract(&self.id, || self.e.storage().instance().get_ttl())
    }
}

// ----------------------------------------------------------------- publishing

#[test]
fn t01_publish_asks_no_signature_and_stores_the_owner_and_the_limit() {
    let f = Fixture::new();
    // Checked before any other call, so it is the publish's own list.
    assert!(f.e.auths().is_empty());
    assert_eq!(
        f.membership.summary(),
        MembershipSummary { owner: f.owner.clone(), members: 0, most_members: MOST }
    );
    // Nobody is a member yet, the owner included.
    assert!(!f.membership.is_member(&f.owner));
    assert_eq!(f.instance_ttl(), THIRTY_DAYS);
}

// --------------------------------------------------------------------- giving

#[test]
fn t02_the_owner_gives_a_wallet_one_membership_with_its_vote_switched_on() {
    let f = Fixture::new();
    let ada = Address::generate(&f.e);
    assert!(f.give_signed_by(&f.owner.clone(), &ada));
    // Exactly the owner signed exactly this give: the new member signed nothing.
    assert_eq!(f.e.auths().len(), 1);
    assert_eq!(f.e.auths()[0].0, f.owner);
    // The give tells the network three things: the member votes with their own membership,
    // one membership was made for them, and their voting power went from 0 to 1.
    assert_eq!(
        f.e.events().all().filter_by_contract(&f.id),
        std::vec![
            DelegateChanged { delegator: ada.clone(), from_delegate: None, to_delegate: ada.clone() }.to_xdr(&f.e, &f.id),
            Mint { to: ada.clone(), amount: 1 }.to_xdr(&f.e, &f.id),
            DelegateVotesChanged { delegate: ada.clone(), previous_votes: 0, new_votes: 1 }.to_xdr(&f.e, &f.id),
        ]
    );
    assert!(f.membership.is_member(&ada));
    assert_eq!(f.members(), 1);
    // The owner gave a membership and holds none: owning the list is not being on it.
    assert!(!f.membership.is_member(&f.owner));
}

#[test]
fn t03_the_owner_may_give_themself_a_membership_like_anyone_else() {
    let f = Fixture::new();
    assert!(f.give_signed_by(&f.owner.clone(), &f.owner.clone()));
    assert!(f.membership.is_member(&f.owner));
    assert_eq!(f.members(), 1);
}

#[test]
fn t04_a_wallet_holds_one_membership_and_a_second_give_is_refused() {
    let f = Fixture::new();
    let ada = f.new_member();
    f.e.mock_all_auths();
    assert_eq!(f.membership.try_give(&ada), Err(Ok(refusal(Error::AlreadyMember as u32))));
    // A ledger later it is refused the same way, and nothing changed.
    f.at_ledger(START + 1);
    assert_eq!(f.membership.try_give(&ada), Err(Ok(refusal(900))));
    assert_eq!(f.members(), 1);
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &START), 1);
}

#[test]
fn t05_only_the_owner_gives() {
    let f = Fixture::new();
    let ada = f.new_member();
    let bo = Address::generate(&f.e);
    // Signed by nobody.
    assert!(f.membership.mock_auths(&[]).try_give(&bo).is_err());
    // Signed by a member, and by the wallet that would receive it: neither is the owner.
    assert!(!f.give_signed_by(&ada, &bo));
    assert!(!f.give_signed_by(&bo, &bo));
    assert!(!f.membership.is_member(&bo));
    assert_eq!(f.members(), 1);
    // Signed by the owner, the same give goes through.
    assert!(f.give_signed_by(&f.owner.clone(), &bo));
    assert!(f.membership.is_member(&bo));
}

#[test]
fn t06_the_fiftieth_membership_is_given_and_the_fifty_first_is_refused() {
    let f = Fixture::new();
    f.e.mock_all_auths();
    for _ in 0..(MOST - 1) {
        f.membership.give(&Address::generate(&f.e));
    }
    // One below the limit.
    assert_eq!(f.members(), MOST - 1);
    // Exactly on it.
    let fiftieth = Address::generate(&f.e);
    f.membership.give(&fiftieth);
    assert_eq!(f.members(), MOST);
    assert!(f.membership.is_member(&fiftieth));
    // One past it: OpenZeppelin's own refusal, and nothing changed.
    let late = Address::generate(&f.e);
    assert_eq!(f.membership.try_give(&late), Err(Ok(refusal(EXCEEDED_CAP))));
    assert!(!f.membership.is_member(&late));
    assert_eq!(f.members(), MOST);
    f.at_ledger(START + 1);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&START), MOST as u128);
}

// ------------------------------------------------------- voting power in time

#[test]
fn t07_a_membership_counts_from_the_ledger_it_was_given_in_and_not_before() {
    let f = Fixture::new();
    let given_in = START + 5;
    f.at_ledger(given_in);
    let ada = f.new_member();
    f.at_ledger(given_in + 1);
    // One ledger before the give, in it, and after it.
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &(given_in - 1)), 0);
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &given_in), 1);
    f.at_ledger(given_in + 100);
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &(given_in + 99)), 1);
    // A wallet with no membership has no voting power at any moment.
    let stranger = Address::generate(&f.e);
    assert_eq!(f.membership.get_votes_at_checkpoint(&stranger, &given_in), 0);
}

#[test]
fn t08_the_total_voting_power_of_a_past_ledger_leaves_out_later_members() {
    let f = Fixture::new();
    let ada = f.new_member();
    let bo = f.new_member();
    f.at_ledger(START + 10);
    let cy = f.new_member();
    f.at_ledger(START + 20);
    // Before anyone, with the first two, and with all three.
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&(START - 1)), 0);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&START), 2);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&(START + 9)), 2);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&(START + 10)), 3);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&(START + 19)), 3);
    // Each member's own power in the same ledgers: one vote each, never more.
    for early in [&ada, &bo] {
        assert_eq!(f.membership.get_votes_at_checkpoint(early, &START), 1);
        assert_eq!(f.membership.get_votes_at_checkpoint(early, &(START + 19)), 1);
    }
    assert_eq!(f.membership.get_votes_at_checkpoint(&cy, &(START + 9)), 0);
    assert_eq!(f.membership.get_votes_at_checkpoint(&cy, &(START + 10)), 1);
}

#[test]
fn t09_only_a_past_ledger_can_be_asked_about() {
    let f = Fixture::new();
    let ada = f.new_member();
    f.at_ledger(START + 3);
    // The ledger before now is the newest one with an answer.
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &(START + 2)), 1);
    assert_eq!(f.membership.get_total_supply_at_checkpoint(&(START + 2)), 1);
    // Now, and one ledger ahead: the votes part's own refusal.
    for ledger in [START + 3, START + 4] {
        assert_eq!(
            f.membership.try_get_votes_at_checkpoint(&ada, &ledger),
            Err(Ok(refusal(FUTURE_LOOKUP)))
        );
        assert_eq!(
            f.membership.try_get_total_supply_at_checkpoint(&ledger),
            Err(Ok(refusal(FUTURE_LOOKUP)))
        );
    }
}

// ------------------------------------------------- what the contract never does

#[test]
fn t10_no_call_moves_a_membership_takes_one_back_or_hands_a_vote_to_someone_else() {
    let f = Fixture::new();
    let ada = f.new_member();
    let bo = Address::generate(&f.e);
    f.at_ledger(START + 1);
    f.e.mock_all_auths();
    let e = &f.e;
    let a = |who: &Address| -> Val { who.into_val(e) };
    let one: Val = 1i128.into_val(e);
    let ledger: Val = (START + 500).into_val(e);
    let shapes = [
        vec![e],
        vec![e, a(&ada)],
        vec![e, a(&ada), a(&bo)],
        vec![e, a(&ada), one],
        vec![e, a(&ada), a(&bo), one],
        vec![e, a(&ada), a(&bo), one, ledger],
        vec![e, a(&bo), a(&ada), a(&bo), one],
    ];
    let names = [
        "transfer", "transfer_from", "approve", "allowance", "burn", "burn_from", "mint", "take_back", "remove",
        "delegate", "set_owner", "transfer_ownership", "accept_ownership", "renounce_ownership", "set_cap", "upgrade",
    ];
    for name in names {
        for args in &shapes {
            let answer = e.try_invoke_contract::<Val, soroban_sdk::Error>(&f.id, &Symbol::new(e, name), args.clone());
            assert!(answer.is_err(), "the contract answered {name} with {} values", args.len());
        }
    }
    assert!(f.membership.is_member(&ada));
    assert!(!f.membership.is_member(&bo));
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &START), 1);
    assert_eq!(f.membership.get_votes_at_checkpoint(&bo, &START), 0);
    assert_eq!(f.membership.summary(), MembershipSummary { owner: f.owner.clone(), members: 1, most_members: MOST });
}

// --------------------------------------------------- read by another contract

/// The two calls the treasury makes, with exactly the names and inputs that
/// `contracts/treasury/src/lib.rs` describes them with. Only the client that
/// this makes is used, never the trait itself.
#[contractclient(name = "TreasuryReadsClient")]
#[allow(dead_code)]
pub trait TreasuryReads {
    fn get_votes_at_checkpoint(e: Env, account: Address, ledger: u32) -> u128;
    fn get_total_supply_at_checkpoint(e: Env, ledger: u32) -> u128;
}

/// A stand-in for the treasury: it asks the membership contract what the
/// treasury asks when a proposal is made, one ledger back from now.
#[contract]
pub struct StandInTreasury;

#[contractimpl]
impl StandInTreasury {
    pub fn power_before_now(e: Env, membership: Address, account: Address) -> (u128, u128) {
        let ledger = e.ledger().sequence() - 1;
        let reads = TreasuryReadsClient::new(&e, &membership);
        (reads.get_votes_at_checkpoint(&account, &ledger), reads.get_total_supply_at_checkpoint(&ledger))
    }
}

#[test]
fn t11_another_contract_reads_a_members_power_and_the_total_one_ledger_back() {
    let f = Fixture::new();
    let ada = f.new_member();
    let bo = f.new_member();
    let treasury = StandInTreasuryClient::new(&f.e, &f.e.register(StandInTreasury, ()));
    // In the ledger of the gives, one ledger back holds nobody yet.
    assert_eq!(treasury.power_before_now(&f.id, &ada), (0, 0));
    f.at_ledger(START + 1);
    let cy = f.new_member();
    // One ledger later: the first two count, the member given just now does not yet.
    assert_eq!(treasury.power_before_now(&f.id, &ada), (1, 2));
    assert_eq!(treasury.power_before_now(&f.id, &bo), (1, 2));
    assert_eq!(treasury.power_before_now(&f.id, &cy), (0, 2));
    f.at_ledger(START + 2);
    assert_eq!(treasury.power_before_now(&f.id, &cy), (1, 3));
    // The reads asked nobody to sign.
    assert!(f.e.auths().is_empty());
}

// ---------------------------------------------------------------- staying alive

#[test]
fn t12_a_give_and_a_read_of_past_power_keep_the_contract_alive_for_thirty_days() {
    let f = Fixture::new();
    let ada = f.new_member();
    assert_eq!(f.instance_ttl(), THIRTY_DAYS);
    // Two days on, 28 days are left: a give tops the lifetime up again.
    let two_days = 2 * 17_280;
    f.at_ledger(START + two_days);
    assert_eq!(f.instance_ttl(), THIRTY_DAYS - two_days);
    f.new_member();
    assert_eq!(f.instance_ttl(), THIRTY_DAYS);
    // So does the treasury's question about a past ledger.
    f.at_ledger(START + 2 * two_days);
    assert_eq!(f.instance_ttl(), THIRTY_DAYS - two_days);
    assert_eq!(f.membership.get_votes_at_checkpoint(&ada, &START), 1);
    assert_eq!(f.instance_ttl(), THIRTY_DAYS);
}
