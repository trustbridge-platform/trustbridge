#![no_std]

//! TrustBridge milestone escrow.
//!
//! Donors send funds to the contract instead of straight to the campaign owner.
//! The campaign is split into milestones (shares in basis points that add up to
//! 10,000). A designated approver signs off each milestone before the review
//! deadline; anyone can then trigger the release of that milestone's share to
//! the owner. Whatever was never approved by the review deadline can be
//! reclaimed by donors, in proportion to what each of them gave.
//!
//! Funds are held in one SEP-41 token (native XLM on testnet and mainnet),
//! chosen once at deployment.

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env, Vec};

const MAX_MILESTONES: u32 = 10;
const BPS_TOTAL: u32 = 10_000;

// Persistent entries expire unless they are extended, so every write bumps the
// entry to about 30 days (the network allows slightly more than 31).
const LEDGERS_PER_DAY: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 30 * LEDGERS_PER_DAY;
const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - LEDGERS_PER_DAY;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    CampaignExists = 2,
    CampaignNotFound = 3,
    InvalidAmount = 4,
    InvalidDeadlines = 5,
    InvalidMilestones = 6,
    FundingClosed = 7,
    ReviewClosed = 8,
    ReviewStillOpen = 9,
    MilestoneNotFound = 10,
    AlreadyApproved = 11,
    NotApproved = 12,
    AlreadyReleased = 13,
    AlreadyRefunded = 14,
    NothingToRefund = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Campaign {
    /// Receives the released milestones.
    pub owner: Address,
    /// Signs off milestones (for example a verified aid partner).
    pub approver: Address,
    /// Funding target, informational (releases do not wait for it).
    pub goal: i128,
    /// Total donated so far, in token base units.
    pub raised: i128,
    /// Donations are accepted until this unix time (seconds).
    pub funding_deadline: u64,
    /// Milestones can be approved until this unix time; after it, donors can
    /// reclaim the share that was never approved.
    pub review_deadline: u64,
    /// Share of the funds each milestone unlocks, in basis points.
    pub milestones: Vec<u32>,
    pub approved: Vec<bool>,
    pub released: Vec<bool>,
}

#[contracttype]
pub enum DataKey {
    Token,
    Campaign(u32),
    Donation(u32, Address),
    Refunded(u32, Address),
}

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {
    /// Runs once at deployment. `token` is the contract address of the asset
    /// that campaigns are funded in.
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
    }

    /// Open a campaign. The owner signs; anyone may create campaigns.
    pub fn create_campaign(
        env: Env,
        campaign_id: u32,
        owner: Address,
        approver: Address,
        goal: i128,
        funding_deadline: u64,
        review_deadline: u64,
        milestones: Vec<u32>,
    ) -> Result<(), Error> {
        owner.require_auth();

        let key = DataKey::Campaign(campaign_id);
        if env.storage().persistent().has(&key) {
            return Err(Error::CampaignExists);
        }
        if goal <= 0 {
            return Err(Error::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        if funding_deadline <= now || review_deadline <= funding_deadline {
            return Err(Error::InvalidDeadlines);
        }
        validate_milestones(&milestones)?;

        let count = milestones.len();
        let mut approved: Vec<bool> = Vec::new(&env);
        let mut released: Vec<bool> = Vec::new(&env);
        for _ in 0..count {
            approved.push_back(false);
            released.push_back(false);
        }

        let campaign = Campaign {
            owner,
            approver,
            goal,
            raised: 0,
            funding_deadline,
            review_deadline,
            milestones,
            approved,
            released,
        };
        save_campaign(&env, campaign_id, &campaign);
        Ok(())
    }

    /// Donate to a campaign. The donor signs and the funds move into escrow.
    pub fn donate(env: Env, campaign_id: u32, donor: Address, amount: i128) -> Result<(), Error> {
        donor.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let mut campaign = load_campaign(&env, campaign_id)?;
        if env.ledger().timestamp() > campaign.funding_deadline {
            return Err(Error::FundingClosed);
        }

        let donation_key = DataKey::Donation(campaign_id, donor.clone());
        let previous: i128 = env
            .storage()
            .persistent()
            .get::<DataKey, i128>(&donation_key)
            .unwrap_or(0);
        let updated = previous.checked_add(amount).ok_or(Error::InvalidAmount)?;
        campaign.raised = campaign
            .raised
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;

        // Update our books first, then move the money.
        env.storage().persistent().set(&donation_key, &updated);
        env.storage()
            .persistent()
            .extend_ttl(&donation_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        save_campaign(&env, campaign_id, &campaign);

        token_client(&env)?.transfer(&donor, &env.current_contract_address(), &amount);
        Ok(())
    }

    /// The approver signs off one milestone (before the review deadline).
    pub fn approve_milestone(env: Env, campaign_id: u32, index: u32) -> Result<(), Error> {
        let mut campaign = load_campaign(&env, campaign_id)?;
        campaign.approver.require_auth();

        if env.ledger().timestamp() > campaign.review_deadline {
            return Err(Error::ReviewClosed);
        }
        if index >= campaign.milestones.len() {
            return Err(Error::MilestoneNotFound);
        }
        if campaign.approved.get(index).unwrap_or(false) {
            return Err(Error::AlreadyApproved);
        }

        campaign.approved.set(index, true);
        save_campaign(&env, campaign_id, &campaign);
        Ok(())
    }

    /// Pay an approved milestone's share to the owner. Anyone may call this;
    /// the money can only ever go to the owner. Returns the amount paid.
    pub fn release(env: Env, campaign_id: u32, index: u32) -> Result<i128, Error> {
        let mut campaign = load_campaign(&env, campaign_id)?;
        if index >= campaign.milestones.len() {
            return Err(Error::MilestoneNotFound);
        }
        if !campaign.approved.get(index).unwrap_or(false) {
            return Err(Error::NotApproved);
        }
        if campaign.released.get(index).unwrap_or(false) {
            return Err(Error::AlreadyReleased);
        }

        let bps = campaign.milestones.get(index).ok_or(Error::MilestoneNotFound)?;
        let amount = share(campaign.raised, bps)?;

        campaign.released.set(index, true);
        save_campaign(&env, campaign_id, &campaign);

        if amount > 0 {
            token_client(&env)?.transfer(&env.current_contract_address(), &campaign.owner, &amount);
        }
        Ok(amount)
    }

    /// After the review deadline, a donor reclaims their share of whatever was
    /// never approved. Returns the amount refunded.
    pub fn refund(env: Env, campaign_id: u32, donor: Address) -> Result<i128, Error> {
        donor.require_auth();

        let campaign = load_campaign(&env, campaign_id)?;
        if env.ledger().timestamp() <= campaign.review_deadline {
            return Err(Error::ReviewStillOpen);
        }

        let refunded_key = DataKey::Refunded(campaign_id, donor.clone());
        if env.storage().persistent().has(&refunded_key) {
            return Err(Error::AlreadyRefunded);
        }

        let amount = refundable_amount(&env, campaign_id, &campaign, &donor)?;
        if amount <= 0 {
            return Err(Error::NothingToRefund);
        }

        env.storage().persistent().set(&refunded_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&refunded_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        token_client(&env)?.transfer(&env.current_contract_address(), &donor, &amount);
        Ok(amount)
    }

    pub fn get_campaign(env: Env, campaign_id: u32) -> Result<Campaign, Error> {
        load_campaign(&env, campaign_id)
    }

    /// Total a donor has given to a campaign.
    pub fn get_donation(env: Env, campaign_id: u32, donor: Address) -> i128 {
        env.storage()
            .persistent()
            .get::<DataKey, i128>(&DataKey::Donation(campaign_id, donor))
            .unwrap_or(0)
    }

    /// What the donor could reclaim right now (zero until the review deadline
    /// has passed, and zero again after they have refunded).
    pub fn refundable(env: Env, campaign_id: u32, donor: Address) -> Result<i128, Error> {
        let campaign = load_campaign(&env, campaign_id)?;
        if env.ledger().timestamp() <= campaign.review_deadline {
            return Ok(0);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Refunded(campaign_id, donor.clone()))
        {
            return Ok(0);
        }
        refundable_amount(&env, campaign_id, &campaign, &donor)
    }
}

fn validate_milestones(milestones: &Vec<u32>) -> Result<(), Error> {
    let count = milestones.len();
    if count == 0 || count > MAX_MILESTONES {
        return Err(Error::InvalidMilestones);
    }
    let mut total: u32 = 0;
    for bps in milestones.iter() {
        if bps == 0 {
            return Err(Error::InvalidMilestones);
        }
        total = total.checked_add(bps).ok_or(Error::InvalidMilestones)?;
    }
    if total != BPS_TOTAL {
        return Err(Error::InvalidMilestones);
    }
    Ok(())
}

/// `value * bps / 10_000`, rounding down.
fn share(value: i128, bps: u32) -> Result<i128, Error> {
    let scaled = value
        .checked_mul(bps as i128)
        .ok_or(Error::InvalidAmount)?;
    Ok(scaled / (BPS_TOTAL as i128))
}

/// Share of a donation that was never approved, rounded down so the contract
/// can never pay out more than it holds.
fn refundable_amount(
    env: &Env,
    campaign_id: u32,
    campaign: &Campaign,
    donor: &Address,
) -> Result<i128, Error> {
    let donated: i128 = env
        .storage()
        .persistent()
        .get::<DataKey, i128>(&DataKey::Donation(campaign_id, donor.clone()))
        .unwrap_or(0);
    if donated <= 0 {
        return Ok(0);
    }

    let mut approved_bps: u32 = 0;
    for index in 0..campaign.milestones.len() {
        if campaign.approved.get(index).unwrap_or(false) {
            approved_bps += campaign.milestones.get(index).unwrap_or(0);
        }
    }
    share(donated, BPS_TOTAL - approved_bps)
}

fn load_campaign(env: &Env, campaign_id: u32) -> Result<Campaign, Error> {
    env.storage()
        .persistent()
        .get::<DataKey, Campaign>(&DataKey::Campaign(campaign_id))
        .ok_or(Error::CampaignNotFound)
}

fn save_campaign(env: &Env, campaign_id: u32, campaign: &Campaign) {
    let key = DataKey::Campaign(campaign_id);
    env.storage().persistent().set(&key, campaign);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn token_client(env: &Env) -> Result<token::Client<'_>, Error> {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    let token: Address = env
        .storage()
        .instance()
        .get::<DataKey, Address>(&DataKey::Token)
        .ok_or(Error::NotInitialized)?;
    Ok(token::Client::new(env, &token))
}

#[cfg(test)]
mod test;
