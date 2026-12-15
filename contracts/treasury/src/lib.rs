//! Treasury: group money that leaves only after a majority of the members
//! approve the payment.
//!
//! Anyone pays test XLM in. A member proposes a payment: a receiver, an amount
//! and a short reason. Members approve it, each once. When the approvals hold
//! more than half of the voting power, anyone carries the payment out, once.
//! A proposal that is not paid out within the set days ends unused.
//!
//! Voting power comes from the `membership` contract, and it is counted as it
//! stood when the proposal was made: the membership contract remembers every
//! wallet's power ledger by ledger. So a membership given after a proposal
//! adds nothing to that proposal, neither an approval nor a higher bar.
//!
//! The treasury has no owner. No call takes money out except a proposal that
//! the members approved. Who is a member is the membership contract's matter:
//! its owner gives the memberships, and so decides who holds the votes.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, token, Address, Env, String,
    Vec,
};

#[cfg(test)]
mod test;

/// One day of ledgers, at five seconds each.
const DAY_IN_LEDGERS: u32 = 17_280;
/// How long a record stays alive after each write: 30 days.
const KEEP_ALIVE: u32 = 30 * DAY_IN_LEDGERS;
/// A write tops that lifetime up once 29 days or fewer are left.
const KEEP_ALIVE_BELOW: u32 = KEEP_ALIVE - DAY_IN_LEDGERS;
/// One day of the network's clock, in seconds.
const DAY_IN_SECONDS: u64 = 86_400;
/// The longest a proposal may stay open: as long as its record is kept alive.
const MOST_OPEN_DAYS: u32 = 30;
/// The longest reason, in bytes: a short sentence.
const MOST_REASON_BYTES: u32 = 160;
/// The most proposals one reading of `latest` or `before` answers.
const MOST_LISTED: u32 = 10;

/// The two calls of `contracts/membership/` the treasury makes, with exactly
/// its names and inputs.
#[contractclient(name = "MembershipClient")]
pub trait Membership {
    fn get_votes_at_checkpoint(e: Env, account: Address, ledger: u32) -> u128;
    fn get_total_supply_at_checkpoint(e: Env, ledger: u32) -> u128;
}

/// Every refusal of this contract's own. The membership contract's own
/// refusal is 900, so the treasury's start at 910 and no number means two
/// things in this app.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The days a proposal stays open, given at publish, are not 1 to 30.
    OpenDaysOutOfRange = 910,
    /// An amount of zero or less.
    AmountNotPositive = 911,
    /// The wallet that pays in holds less test XLM than the amount.
    NotEnoughTestMoney = 912,
    /// The wallet that proposes held no membership just before the proposal.
    NotAMember = 913,
    /// The reason is empty or longer than 160 bytes.
    ReasonLengthWrong = 914,
    /// No proposal has this number.
    NoSuchProposal = 915,
    /// The proposal's days are over: it ended unused.
    ProposalEnded = 916,
    /// The proposal was already paid out.
    AlreadyPaid = 917,
    /// This member already approved the proposal.
    AlreadyApproved = 918,
    /// The wallet held no membership when the proposal was made.
    NoPowerForProposal = 919,
    /// The approvals do not hold more than half of the voting power yet.
    NotEnoughApprovals = 920,
    /// The treasury holds less test XLM than the proposal's amount.
    NotEnoughInTreasury = 921,
    /// The reason is not plain text on one line: it holds bytes that are no letters, or a line break or another control character.
    ReasonNotText = 922,
}

// Each key carries the app's own word, so none is one of OpenZeppelin's.
#[contracttype]
#[derive(Clone)]
enum DataKey {
    TreasurySettings,
    TreasuryProposals,
    TreasuryProposal(u32),
    TreasuryApproval(u32, Address),
}

/// The values the treasury was published with.
#[contracttype]
#[derive(Clone)]
struct Settings {
    membership: Address,
    money_contract: Address,
    open_days: u32,
}

/// One proposed payment, as it stands.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentProposal {
    /// Its number: 1 for the first proposal, then 2, and so on.
    pub id: u32,
    /// The member who proposed it.
    pub proposer: Address,
    /// Who the payment goes to.
    pub receiver: Address,
    /// The test XLM to pay, in its smallest unit.
    pub amount: i128,
    /// The short reason the proposer wrote.
    pub reason: String,
    /// When it was made, in seconds of the network's clock.
    pub made_at: u64,
    /// When it ends unused: it is open while the clock is before this.
    pub closes_at: u64,
    /// The ledger whose voting power counts: the one just before the proposal.
    pub power_ledger: u32,
    /// The voting power of all members together in that ledger.
    pub total_power: u128,
    /// The voting power of the members who approved so far.
    pub approved_power: u128,
    /// Whether the payment was carried out.
    pub paid: bool,
}

/// What the app's page shows about the treasury.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasurySummary {
    /// The membership contract whose voting power counts.
    pub membership: Address,
    /// The test money's contract.
    pub money_contract: Address,
    /// How many days a proposal stays open.
    pub open_days: u32,
    /// The test XLM the treasury holds, in its smallest unit.
    pub balance: i128,
    /// How many proposals have been made.
    pub proposals: u32,
}

/// One wallet's part in one proposal.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemberStanding {
    /// The voting power the wallet had when the proposal was made: 0 means it cannot approve.
    pub power: u128,
    /// Whether the wallet approved the proposal.
    pub approved: bool,
}

#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    /// Runs once, when the contract is published: checks and stores its values.
    pub fn __constructor(e: &Env, membership: Address, money_contract: Address, open_days: u32) {
        if open_days == 0 || open_days > MOST_OPEN_DAYS {
            panic_with_error!(e, Error::OpenDaysOutOfRange);
        }
        let settings = Settings { membership, money_contract, open_days };
        e.storage().instance().set(&DataKey::TreasurySettings, &settings);
        keep_treasury_alive(e);
    }

    /// Anyone, signing this call: pays `amount` of their own test XLM into the treasury.
    pub fn pay_in(e: &Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::AmountNotPositive);
        }
        let money = money(e);
        if money.balance(&from) < amount {
            return Err(Error::NotEnoughTestMoney);
        }
        money.transfer(&from, &e.current_contract_address(), &amount);
        keep_treasury_alive(e);
        Ok(())
    }

    /// A member only, signing this call: proposes paying `amount` to `receiver` for `reason`, and answers the proposal's number.
    pub fn propose(e: &Env, proposer: Address, receiver: Address, amount: i128, reason: String) -> Result<u32, Error> {
        proposer.require_auth();
        if amount <= 0 {
            return Err(Error::AmountNotPositive);
        }
        if reason.len() == 0 || reason.len() > MOST_REASON_BYTES {
            return Err(Error::ReasonLengthWrong);
        }
        if !is_plain_text(&reason) {
            return Err(Error::ReasonNotText);
        }
        let settings = settings(e);
        // Voting power counts as it stood one ledger ago: the newest moment the
        // membership contract can answer for, and one that nothing in this
        // ledger can still change.
        let power_ledger = e.ledger().sequence() - 1;
        let membership = MembershipClient::new(e, &settings.membership);
        if membership.get_votes_at_checkpoint(&proposer, &power_ledger) == 0 {
            return Err(Error::NotAMember);
        }
        let id = proposals_made(e) + 1;
        let made_at = e.ledger().timestamp();
        let proposal = PaymentProposal {
            id,
            proposer,
            receiver,
            amount,
            reason,
            made_at,
            closes_at: made_at + settings.open_days as u64 * DAY_IN_SECONDS,
            power_ledger,
            total_power: membership.get_total_supply_at_checkpoint(&power_ledger),
            approved_power: 0,
            paid: false,
        };
        store_proposal(e, &proposal);
        e.storage().instance().set(&DataKey::TreasuryProposals, &id);
        keep_treasury_alive(e);
        Ok(id)
    }

    /// A member only, signing this call: approves proposal `id` once, with the voting power they had when it was made.
    pub fn approve(e: &Env, member: Address, id: u32) -> Result<(), Error> {
        member.require_auth();
        let mut proposal = open_proposal(e, id)?;
        let approval = DataKey::TreasuryApproval(id, member.clone());
        if e.storage().persistent().has(&approval) {
            return Err(Error::AlreadyApproved);
        }
        let power = membership(e).get_votes_at_checkpoint(&member, &proposal.power_ledger);
        if power == 0 {
            return Err(Error::NoPowerForProposal);
        }
        proposal.approved_power += power;
        e.storage().persistent().set(&approval, &true);
        e.storage().persistent().extend_ttl(&approval, KEEP_ALIVE_BELOW, KEEP_ALIVE);
        store_proposal(e, &proposal);
        keep_treasury_alive(e);
        Ok(())
    }

    /// Anyone: carries out proposal `id` once, when its approvals hold more than half of the voting power.
    pub fn pay_out(e: &Env, id: u32) -> Result<(), Error> {
        let mut proposal = open_proposal(e, id)?;
        if !has_majority(&proposal) {
            return Err(Error::NotEnoughApprovals);
        }
        let money = money(e);
        let treasury = e.current_contract_address();
        if money.balance(&treasury) < proposal.amount {
            return Err(Error::NotEnoughInTreasury);
        }
        proposal.paid = true;
        store_proposal(e, &proposal);
        money.transfer(&treasury, &proposal.receiver, &proposal.amount);
        keep_treasury_alive(e);
        Ok(())
    }

    /// Anyone: the treasury's values, the test XLM it holds and how many proposals were made.
    pub fn summary(e: &Env) -> TreasurySummary {
        let settings = settings(e);
        TreasurySummary {
            balance: money(e).balance(&e.current_contract_address()),
            membership: settings.membership,
            money_contract: settings.money_contract,
            open_days: settings.open_days,
            proposals: proposals_made(e),
        }
    }

    /// Anyone: proposal `id` as it stands.
    pub fn proposal(e: &Env, id: u32) -> Result<PaymentProposal, Error> {
        stored_proposal(e, id)
    }

    /// Anyone: the newest proposals first, at most `count` of them and never more than 10.
    pub fn latest(e: &Env, count: u32) -> Vec<PaymentProposal> {
        listed_from(e, proposals_made(e), count)
    }

    /// Anyone: the proposals made before proposal `id`, the newest of them first, at most `count` and never more than 10.
    pub fn before(e: &Env, id: u32, count: u32) -> Vec<PaymentProposal> {
        listed_from(e, id.saturating_sub(1).min(proposals_made(e)), count)
    }

    /// Anyone: the voting power `member` had when proposal `id` was made, and whether they approved it.
    pub fn standing(e: &Env, id: u32, member: Address) -> Result<MemberStanding, Error> {
        let proposal = stored_proposal(e, id)?;
        Ok(MemberStanding {
            power: membership(e).get_votes_at_checkpoint(&member, &proposal.power_ledger),
            approved: e.storage().persistent().has(&DataKey::TreasuryApproval(id, member)),
        })
    }
}

/// The proposals from number `newest` downwards, at most `count` of them and never more than 10.
fn listed_from(e: &Env, newest: u32, count: u32) -> Vec<PaymentProposal> {
    let listed = count.min(MOST_LISTED).min(newest);
    let mut list = Vec::new(e);
    for back in 0..listed {
        if let Ok(proposal) = stored_proposal(e, newest - back) {
            list.push_back(proposal);
        }
    }
    list
}

/// Whether `reason`, already known to be 1 to 160 bytes long, is plain text on
/// one line: letters a page can show, with no line break or other control
/// character among them.
fn is_plain_text(reason: &String) -> bool {
    let mut bytes = [0u8; MOST_REASON_BYTES as usize];
    let written = &mut bytes[..reason.len() as usize];
    reason.copy_into_slice(written);
    match core::str::from_utf8(written) {
        Ok(text) => !text.chars().any(char::is_control),
        Err(_) => false,
    }
}

/// More than half: with 4 votes in all, 3 approve it and 2 do not; with 5, 3 do.
fn has_majority(proposal: &PaymentProposal) -> bool {
    proposal.approved_power > proposal.total_power / 2
}

/// Proposal `id`, if it can still be approved or paid out: not paid yet, and its days not over.
fn open_proposal(e: &Env, id: u32) -> Result<PaymentProposal, Error> {
    let proposal = stored_proposal(e, id)?;
    if proposal.paid {
        return Err(Error::AlreadyPaid);
    }
    if e.ledger().timestamp() >= proposal.closes_at {
        return Err(Error::ProposalEnded);
    }
    Ok(proposal)
}

fn stored_proposal(e: &Env, id: u32) -> Result<PaymentProposal, Error> {
    e.storage().persistent().get(&DataKey::TreasuryProposal(id)).ok_or(Error::NoSuchProposal)
}

/// Writes the proposal and keeps its record alive for 30 days.
fn store_proposal(e: &Env, proposal: &PaymentProposal) {
    let key = DataKey::TreasuryProposal(proposal.id);
    e.storage().persistent().set(&key, proposal);
    e.storage().persistent().extend_ttl(&key, KEEP_ALIVE_BELOW, KEEP_ALIVE);
}

fn proposals_made(e: &Env) -> u32 {
    e.storage().instance().get(&DataKey::TreasuryProposals).unwrap_or(0)
}

fn settings(e: &Env) -> Settings {
    e.storage().instance().get(&DataKey::TreasurySettings).unwrap()
}

/// The membership contract, to ask it about voting power.
fn membership(e: &Env) -> MembershipClient<'_> {
    MembershipClient::new(e, &settings(e).membership)
}

/// The test money's contract, to read a balance and to move test XLM.
fn money(e: &Env) -> token::TokenClient<'_> {
    token::TokenClient::new(e, &settings(e).money_contract)
}

/// Tops up the treasury's own record (its values and the proposal count) to 30 days.
fn keep_treasury_alive(e: &Env) {
    e.storage().instance().extend_ttl(KEEP_ALIVE_BELOW, KEEP_ALIVE);
}
