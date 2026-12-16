#!/usr/bin/env bash
# Plays the whole escrow story on the Stellar test network and prints the
# evidence: deploy, create a campaign, donate, approve a milestone, release it,
# then let the review window close and refund the unapproved share.
#
# Needs the Stellar CLI and a built wasm (stellar contract build). Uses
# throwaway keys funded by Friendbot, so no real funds and no secrets.
set -euo pipefail

NETWORK=testnet
WASM=target/wasm32v1-none/release/trustbridge_escrow.wasm
EXPLORER=https://stellar.expert/explorer/testnet

step() { printf '\n==== %s ====\n' "$*"; }

step "1. Create and fund three throwaway test accounts"
for name in tb_owner tb_approver tb_donor; do
  stellar keys generate "$name" --network "$NETWORK" --fund
done
OWNER=$(stellar keys address tb_owner)
APPROVER=$(stellar keys address tb_approver)
DONOR=$(stellar keys address tb_donor)
echo "owner:    $OWNER"
echo "approver: $APPROVER"
echo "donor:    $DONOR"

step "2. Find the native XLM token contract and deploy the escrow"
TOKEN=$(stellar contract id asset --asset native --network "$NETWORK")
echo "token (native XLM): $TOKEN"
CONTRACT=$(stellar contract deploy \
  --wasm "$WASM" \
  --source-account tb_owner \
  --network "$NETWORK" \
  -- --token "$TOKEN")
echo "escrow contract: $CONTRACT"
echo "explorer: $EXPLORER/contract/$CONTRACT"

invoke() {
  local who=$1
  shift
  stellar contract invoke --id "$CONTRACT" --source-account "$who" --network "$NETWORK" -- "$@"
}
balance() {
  stellar contract invoke --id "$TOKEN" --source-account tb_owner --network "$NETWORK" -- balance --id "$1"
}

NOW=$(date +%s)
FUNDING_DEADLINE=$((NOW + 150))
REVIEW_DEADLINE=$((NOW + 240))

step "3. Create a campaign with two 50% milestones"
invoke tb_owner create_campaign \
  --campaign_id 1 \
  --owner "$OWNER" \
  --approver "$APPROVER" \
  --goal 1000000000 \
  --funding_deadline "$FUNDING_DEADLINE" \
  --review_deadline "$REVIEW_DEADLINE" \
  --milestones '[5000,5000]'

step "4. The donor gives 50 XLM into escrow"
echo "donor balance before: $(balance "$DONOR")"
invoke tb_donor donate --campaign_id 1 --donor "$DONOR" --amount 500000000
echo "donor balance after:  $(balance "$DONOR")"

step "5. The approver signs off milestone 0"
invoke tb_approver approve_milestone --campaign_id 1 --index 0

step "6. Anyone can now release it, and it can only go to the owner"
echo "owner balance before: $(balance "$OWNER")"
invoke tb_donor release --campaign_id 1 --index 0
echo "owner balance after:  $(balance "$OWNER")"

step "7. Campaign state on-chain"
invoke tb_donor get_campaign --campaign_id 1

step "8. Wait for the review window to close (milestone 1 is never approved)"
while [ "$(date +%s)" -le $((REVIEW_DEADLINE + 20)) ]; do
  sleep 5
done

step "9. The donor reclaims the unapproved half"
echo "refundable: $(invoke tb_donor refundable --campaign_id 1 --donor "$DONOR")"
echo "donor balance before refund: $(balance "$DONOR")"
invoke tb_donor refund --campaign_id 1 --donor "$DONOR"
echo "donor balance after refund:  $(balance "$DONOR")"

step "Done"
echo "Contract: $CONTRACT"
echo "Every transaction above is listed at: $EXPLORER/contract/$CONTRACT"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "## TrustBridge escrow: testnet demo"
    echo
    echo "- Contract: \`$CONTRACT\`"
    echo "- Explorer: $EXPLORER/contract/$CONTRACT"
    echo "- Owner: \`$OWNER\`"
    echo "- Approver: \`$APPROVER\`"
    echo "- Donor: \`$DONOR\`"
  } >> "$GITHUB_STEP_SUMMARY"
fi
