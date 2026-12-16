#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, vec, Address, Env,
};

const START: u64 = 1_000;
const FUNDING_DEADLINE: u64 = 2_000;
const REVIEW_DEADLINE: u64 = 4_000;
const CAMPAIGN: u32 = 1;

struct Ctx<'a> {
    env: &'a Env,
    client: EscrowClient<'a>,
    token: token::Client<'a>,
    owner: Address,
    approver: Address,
    donor: Address,
}

/// A fresh environment with a funded donor and the escrow deployed against a
/// test token.
fn setup(env: &Env) -> Ctx<'_> {
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = START);

    let token_admin = Address::generate(env);
    let token_address = env.register_stellar_asset_contract_v2(token_admin).address();
    let token = token::Client::new(env, &token_address);

    let donor = Address::generate(env);
    token::StellarAssetClient::new(env, &token_address).mint(&donor, &10_000);

    let escrow_address = env.register(Escrow, (token_address.clone(),));
    let client = EscrowClient::new(env, &escrow_address);

    Ctx {
        env,
        client,
        token,
        owner: Address::generate(env),
        approver: Address::generate(env),
        donor,
    }
}

/// Two milestones of 50% each.
fn create_campaign(ctx: &Ctx) {
    ctx.client.create_campaign(
        &CAMPAIGN,
        &ctx.owner,
        &ctx.approver,
        &10_000,
        &FUNDING_DEADLINE,
        &REVIEW_DEADLINE,
        &vec![ctx.env, 5_000u32, 5_000u32],
    );
}

fn set_time(env: &Env, timestamp: u64) {
    env.ledger().with_mut(|li| li.timestamp = timestamp);
}

#[test]
fn approved_milestone_pays_the_owner() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);
    assert_eq!(ctx.token.balance(&ctx.donor), 9_000);
    assert_eq!(ctx.token.balance(&ctx.client.address), 1_000);

    ctx.client.approve_milestone(&CAMPAIGN, &0);
    let paid = ctx.client.release(&CAMPAIGN, &0);

    assert_eq!(paid, 500);
    assert_eq!(ctx.token.balance(&ctx.owner), 500);
    assert_eq!(ctx.token.balance(&ctx.client.address), 500);
    assert_eq!(ctx.client.get_campaign(&CAMPAIGN).raised, 1_000);
}

#[test]
fn donations_accumulate_per_donor() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.donate(&CAMPAIGN, &ctx.donor, &300);
    ctx.client.donate(&CAMPAIGN, &ctx.donor, &200);

    assert_eq!(ctx.client.get_donation(&CAMPAIGN, &ctx.donor), 500);
    assert_eq!(ctx.client.get_campaign(&CAMPAIGN).raised, 500);
}

#[test]
fn unapproved_milestone_cannot_be_released() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);
    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);

    assert_eq!(
        ctx.client.try_release(&CAMPAIGN, &0),
        Err(Ok(Error::NotApproved))
    );
    assert_eq!(ctx.token.balance(&ctx.owner), 0);
}

#[test]
fn a_milestone_cannot_be_approved_or_released_twice() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);
    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);

    ctx.client.approve_milestone(&CAMPAIGN, &0);
    assert_eq!(
        ctx.client.try_approve_milestone(&CAMPAIGN, &0),
        Err(Ok(Error::AlreadyApproved))
    );

    ctx.client.release(&CAMPAIGN, &0);
    assert_eq!(
        ctx.client.try_release(&CAMPAIGN, &0),
        Err(Ok(Error::AlreadyReleased))
    );
}

#[test]
fn unknown_milestone_is_rejected() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    assert_eq!(
        ctx.client.try_approve_milestone(&CAMPAIGN, &2),
        Err(Ok(Error::MilestoneNotFound))
    );
}

#[test]
fn donations_close_at_the_funding_deadline() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    set_time(&env, FUNDING_DEADLINE + 1);
    assert_eq!(
        ctx.client.try_donate(&CAMPAIGN, &ctx.donor, &100),
        Err(Ok(Error::FundingClosed))
    );
}

#[test]
fn approvals_close_at_the_review_deadline() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    set_time(&env, REVIEW_DEADLINE + 1);
    assert_eq!(
        ctx.client.try_approve_milestone(&CAMPAIGN, &0),
        Err(Ok(Error::ReviewClosed))
    );
}

#[test]
fn donors_reclaim_only_the_unapproved_share() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);
    ctx.client.approve_milestone(&CAMPAIGN, &0);
    ctx.client.release(&CAMPAIGN, &0);

    // Nothing can be reclaimed while the review window is open.
    assert_eq!(ctx.client.refundable(&CAMPAIGN, &ctx.donor), 0);
    assert_eq!(
        ctx.client.try_refund(&CAMPAIGN, &ctx.donor),
        Err(Ok(Error::ReviewStillOpen))
    );

    set_time(&env, REVIEW_DEADLINE + 1);
    assert_eq!(ctx.client.refundable(&CAMPAIGN, &ctx.donor), 500);
    assert_eq!(ctx.client.refund(&CAMPAIGN, &ctx.donor), 500);

    // Half went to the owner for the approved milestone, half came back.
    assert_eq!(ctx.token.balance(&ctx.owner), 500);
    assert_eq!(ctx.token.balance(&ctx.donor), 9_500);
    assert_eq!(ctx.token.balance(&ctx.client.address), 0);

    // Refunds cannot be claimed twice.
    assert_eq!(ctx.client.refundable(&CAMPAIGN, &ctx.donor), 0);
    assert_eq!(
        ctx.client.try_refund(&CAMPAIGN, &ctx.donor),
        Err(Ok(Error::AlreadyRefunded))
    );
}

#[test]
fn fully_approved_campaign_leaves_nothing_to_refund() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);
    ctx.client.approve_milestone(&CAMPAIGN, &0);
    ctx.client.approve_milestone(&CAMPAIGN, &1);
    ctx.client.release(&CAMPAIGN, &0);
    ctx.client.release(&CAMPAIGN, &1);
    assert_eq!(ctx.token.balance(&ctx.owner), 1_000);

    set_time(&env, REVIEW_DEADLINE + 1);
    assert_eq!(
        ctx.client.try_refund(&CAMPAIGN, &ctx.donor),
        Err(Ok(Error::NothingToRefund))
    );
}

#[test]
fn a_campaign_nobody_approves_is_fully_refundable() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.donate(&CAMPAIGN, &ctx.donor, &1_000);
    set_time(&env, REVIEW_DEADLINE + 1);

    assert_eq!(ctx.client.refund(&CAMPAIGN, &ctx.donor), 1_000);
    assert_eq!(ctx.token.balance(&ctx.donor), 10_000);
    assert_eq!(ctx.token.balance(&ctx.client.address), 0);
}

#[test]
fn milestone_shares_must_total_exactly_100_percent() {
    let env = Env::default();
    let ctx = setup(&env);

    for bad in [
        vec![&env, 5_000u32, 4_000u32],
        vec![&env, 6_000u32, 5_000u32],
        vec![&env, 10_000u32, 0u32],
        Vec::<u32>::new(&env),
    ] {
        assert_eq!(
            ctx.client.try_create_campaign(
                &CAMPAIGN,
                &ctx.owner,
                &ctx.approver,
                &10_000,
                &FUNDING_DEADLINE,
                &REVIEW_DEADLINE,
                &bad,
            ),
            Err(Ok(Error::InvalidMilestones))
        );
    }
}

#[test]
fn deadlines_must_be_in_order_and_in_the_future() {
    let env = Env::default();
    let ctx = setup(&env);

    // Funding deadline already passed.
    assert_eq!(
        ctx.client.try_create_campaign(
            &CAMPAIGN,
            &ctx.owner,
            &ctx.approver,
            &10_000,
            &(START - 1),
            &REVIEW_DEADLINE,
            &vec![&env, 10_000u32],
        ),
        Err(Ok(Error::InvalidDeadlines))
    );

    // Review must end after funding.
    assert_eq!(
        ctx.client.try_create_campaign(
            &CAMPAIGN,
            &ctx.owner,
            &ctx.approver,
            &10_000,
            &FUNDING_DEADLINE,
            &FUNDING_DEADLINE,
            &vec![&env, 10_000u32],
        ),
        Err(Ok(Error::InvalidDeadlines))
    );
}

#[test]
fn campaign_ids_are_unique_and_unknown_ids_fail() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    assert_eq!(
        ctx.client.try_create_campaign(
            &CAMPAIGN,
            &ctx.owner,
            &ctx.approver,
            &10_000,
            &FUNDING_DEADLINE,
            &REVIEW_DEADLINE,
            &vec![&env, 10_000u32],
        ),
        Err(Ok(Error::CampaignExists))
    );
    assert_eq!(
        ctx.client.try_donate(&99, &ctx.donor, &100),
        Err(Ok(Error::CampaignNotFound))
    );
}

#[test]
fn zero_and_negative_donations_are_rejected() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    assert_eq!(
        ctx.client.try_donate(&CAMPAIGN, &ctx.donor, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        ctx.client.try_donate(&CAMPAIGN, &ctx.donor, &-5),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn only_the_approver_can_approve() {
    let env = Env::default();
    let ctx = setup(&env);
    create_campaign(&ctx);

    ctx.client.approve_milestone(&CAMPAIGN, &0);

    // The recorded authorisation must be the approver's, not the owner's or a donor's.
    let auths = env.auths();
    let (signer, _) = &auths[0];
    assert_eq!(signer, &ctx.approver);
}
