//! Membership: who belongs to the shared treasury, and with how much voting power.
//!
//! The owner gives a wallet one membership: at most 50 in all, one for each
//! wallet. Nobody takes a membership back and none moves to another wallet:
//! this contract has no transfer, no burn, no allowance and no call that hands
//! a vote to someone else.
//!
//! A membership is one unit of a token built on OpenZeppelin's fungible token
//! with its votes part (`stellar-tokens`, `stellar-governance`). The votes part
//! remembers, ledger by ledger, how much voting power each wallet had. So the
//! treasury can ask "how much did this wallet have when the proposal was
//! made?", and a membership given later does not count for that proposal.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env};
use stellar_access::ownable::{self, OwnableError};
use stellar_governance::votes::{self, VotesStorageKey};
use stellar_macros::only_owner;
use stellar_tokens::fungible::{capped, votes::FungibleVotes, Base};

#[cfg(test)]
mod test;

/// One day of ledgers, at five seconds each (OpenZeppelin's count).
const DAY_IN_LEDGERS: u32 = 17_280;
/// How long the contract's own record stays alive after it is used: 30 days.
const KEEP_ALIVE: u32 = 30 * DAY_IN_LEDGERS;
/// A use tops that lifetime up once 29 days or fewer are left.
const KEEP_ALIVE_BELOW: u32 = KEEP_ALIVE - DAY_IN_LEDGERS;
/// The most memberships there can ever be.
const MOST_MEMBERS: i128 = 50;
/// A wallet holds one membership or none, and one membership is one vote.
const ONE_MEMBERSHIP: i128 = 1;

/// Every refusal of this contract's own, numbered from 900 so that none reads
/// as the test money's (1 to 15) or OpenZeppelin's (100 and up). The 51st
/// membership is OpenZeppelin's `ExceededCap` (106), and a question about a
/// ledger that is not past yet is its `FutureLookup` (4100).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// This wallet already holds a membership.
    AlreadyMember = 900,
}

// This contract stores no record of its own. OpenZeppelin keeps the owner
// (`Owner`), the most memberships (`Cap`), how many are given (`TotalSupply`),
// each wallet's membership (`Balance`) and the voting power over time (the
// votes part's keys). A record added here must carry the app's own word and
// never share one of those names (`docs/stellar/contracts.md` lists them all).

/// What the app's page shows about the memberships.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MembershipSummary {
    /// The owner's wallet: the only one that gives memberships.
    pub owner: Address,
    /// How many memberships have been given.
    pub members: u32,
    /// The most memberships there can ever be.
    pub most_members: u32,
}

#[contract]
pub struct Membership;

#[contractimpl]
impl Membership {
    /// Runs once, when the contract is published: stores the owner and the most memberships there can be.
    pub fn __constructor(e: &Env, owner: Address) {
        ownable::set_owner(e, &owner);
        capped::set_cap(e, MOST_MEMBERS);
        keep_alive(e);
    }

    /// Owner only: gives `to` one membership with its vote switched on, one for each wallet and at most 50 in all.
    #[only_owner]
    pub fn give(e: &Env, to: Address) {
        if Base::balance(e, &to) > 0 {
            panic_with_error!(e, Error::AlreadyMember);
        }
        capped::check_cap(e, ONE_MEMBERSHIP, Base::total_supply(e));
        switch_on_own_vote(e, &to);
        FungibleVotes::mint(e, &to, ONE_MEMBERSHIP);
        keep_alive(e);
    }

    /// Anyone: the owner's wallet, how many memberships are given and the most there can be.
    pub fn summary(e: &Env) -> MembershipSummary {
        MembershipSummary {
            owner: ownable::get_owner(e).unwrap_or_else(|| panic_with_error!(e, OwnableError::OwnerNotSet)),
            members: Base::total_supply(e) as u32,
            most_members: capped::query_cap(e) as u32,
        }
    }

    /// Anyone: whether `who` holds a membership.
    pub fn is_member(e: &Env, who: Address) -> bool {
        Base::balance(e, &who) > 0
    }

    /// Anyone: the voting power `account` had at the end of the past ledger `ledger`: 1 for a member, else 0.
    pub fn get_votes_at_checkpoint(e: &Env, account: Address, ledger: u32) -> u128 {
        keep_alive(e);
        votes::get_votes_at_checkpoint(e, &account, ledger)
    }

    /// Anyone: the voting power of all members together at the end of the past ledger `ledger`.
    pub fn get_total_supply_at_checkpoint(e: &Env, ledger: u32) -> u128 {
        keep_alive(e);
        votes::get_total_supply_at_checkpoint(e, ledger)
    }
}

/// Lets a new member vote with their own membership, from the first moment and for good.
///
/// The votes part counts a wallet's voting power only after the wallet has
/// said who votes with it. Its own call for that, `delegate`, needs the
/// member's signature, and a give is signed by the owner alone. So the give
/// stores what `delegate(member, member)` stores and tells the network the
/// same. It runs before the membership is minted, when the wallet holds
/// nothing, so no voting power has to move.
fn switch_on_own_vote(e: &Env, member: &Address) {
    e.storage().persistent().set(&VotesStorageKey::Delegatee(member.clone()), member);
    votes::emit_delegate_changed(e, member, None, member);
}

/// Tops up the contract's own record (the owner, the limit and the count) to 30 days.
fn keep_alive(e: &Env) {
    e.storage().instance().extend_ttl(KEEP_ALIVE_BELOW, KEEP_ALIVE);
}
