#!/usr/bin/env bash
# Scene: an OpenSpec change is reviewed in the chat. The spec gate shows the change in the conversation, from its
# start, a modified requirement as its difference from the current spec, Enter approves nothing, unsent comments survive a dismissed question and a reload, they go back to Claude
# Code with what the composer says, the second review shows the diff, an edit on disk stops the approval, and the
# plan gate keeps its decision questions.
#   tests/box/box scene <item> tests/box/scenes/spec-review.sh --run after
set -euo pipefail
app() { /opt/box/app.sh "$@"; }
want() { # want <dump expression> <value>
  local v=
  for _ in $(seq 60); do v=$(app dbg "$1" 2>/dev/null || true); [ "$v" = "$2" ] && return 0; sleep 0.1; done
  echo "FAIL expected $1 = $2, saw $v" | tee -a /home/box/out/scene-fail; exit 1
}
shot() { want 'd["renderError"] or ""' ""; app shot "/home/box/out/$1.png" >/dev/null; }
. /home/box/live/env
DIR="$PROJ/openspec/changes/new-1-cart"
case ${1:?setup, play, check or crop} in
  setup)
    mkdir -p "$DIR/specs/shop/cart"
    printf 'schema: spec-driven\n' > "$DIR/.openspec.yaml"
    cat > "$DIR/proposal.md" <<'MD'
## Why

NEW-1 (epic NEW-100) replaces the placeholder cart with the real one. Today the screen is a plain list of names.

## What Changes

- The cart shows the place block, the items with checkboxes and the total.
- Every sum comes from the `cart` response; the app calculates nothing.

## Capabilities

### New Capabilities
- `shop/cart`: the cart screen.
MD
    cat > "$DIR/specs/shop/cart/spec.md" <<'MD'
## Purpose

The cart screen: what goes into the order, where and for how much.

## ADDED Requirements

### Requirement: Place block
When the cart has no `place`, the block SHALL read «Выбрать клинику» and the number of clinics.

#### Scenario: Place not chosen
- **WHEN** the cart arrives with `place_state: "none"` and `clinics_count: 48`
- **THEN** the block reads «Выбрать клинику» and «Доступно в 48 клиниках»

#### Scenario: Place chosen
- **WHEN** the cart arrives with a place
- **THEN** the block shows its name and address
- **AND** «Изменить» leads to place selection

### Requirement: Total
The total SHALL come from `total_price`.

#### Scenario: Nothing checked
- **WHEN** no item is checked
- **THEN** the total reads «0 ₽» and checkout is disabled
MD
    mkdir -p "$PROJ/openspec/specs/shop/panel" "$DIR/specs/shop/panel"
    cat > "$PROJ/openspec/specs/shop/panel/spec.md" <<'MD'
## Purpose

The cart panel over the showcase.

## Requirements

### Requirement: Cart panel
The panel SHALL show the number of tests and the sum, and SHALL stay above the navigation bar while the list scrolls.

#### Scenario: Tests in the cart
- **WHEN** the cart has 3 tests for 1 500 ₽
- **THEN** the panel reads «3 анализа» and «1 500 ₽»

#### Scenario: Empty cart
- **WHEN** the cart is empty
- **THEN** the panel is hidden

#### Scenario: Swipe down
- **WHEN** the user swipes the panel down
- **THEN** the panel is hidden until the next change of the cart
MD
    cat > "$DIR/specs/shop/panel/spec.md" <<'MD'
## MODIFIED Requirements

### Requirement: Cart panel
The panel SHALL show the number of tests and the total price, and SHALL stay above the navigation bar while the list scrolls.

#### Scenario: Tests in the cart
- **WHEN** the cart has 3 tests for 1 500 ₽
- **THEN** the panel reads «3 анализа» and «Итого 1 500 ₽»

#### Scenario: Empty cart
- **WHEN** the cart is empty
- **THEN** the panel is hidden

#### Scenario: Open the cart
- **WHEN** the user taps the panel
- **THEN** the cart screen opens
MD
    cat > "$DIR/design.md" <<'MD'
## Context

The cart is a `StateFlow` in the domain layer.

## Decisions

### D1. The server owns the sums
The app never adds prices. Rejected: local totals, because discounts depend on the place.
MD
    cat > "$DIR/tasks.md" <<'MD'
## 1. Domain

- [ ] 1.1 Add the cart model. Verify: `CartStoreTest` passes.

## 2. Screen

- [ ] 2.1 Build the filled cart. Verify: previews match the frames.
MD
    gate='{"question":"Approve?","header":"Gate","options":[{"label":"Approve"},{"label":"Request changes"}],"multiSelect":false}'
    more='{"question":"Where is the cart kept between sessions?","header":"Storage","options":[{"label":"Room","description":"Survives a restart"},{"label":"Memory"}],"multiSelect":false},{"question":"Run groups 1 and 2 in parallel?","header":"Parallel","options":[{"label":"No, one by one"},{"label":"Yes, two forks"}],"multiSelect":false}'
    cat > "$REPO/tests/e2e/claude/specreview.json" <<JSON
{"turns":[
  {"match":"spec gate","steps":[{"question":{"questions":[$gate],"metadata":{"source":"openspec-review:spec:$DIR"}}},{"text":"Read the answer."}]},
  {"match":"plan gate","steps":[{"question":{"questions":[$gate,$more],"metadata":{"source":"openspec-review:plan:$DIR"}}},{"text":"Read the plan answer."}]}
]}
JSON
    DEV_DIR=/home/box/live "$REPO/tests/e2e/dev-ctl.sh" openc specreview claude
    want 'd["phase"]' idle
    app do chat.focus >/dev/null
    ;;
  play)
    app type "the spec gate"; app key Return
    want 'd["review"]["status"]' ready
    sleep 0.6; shot 1-spec-gate
    want 'd["review"]["reading"]' 0
    for _ in 1 2 3; do app key Return; sleep 0.15; done
    app key Escape; sleep 0.2
    app dbg "(d.get('review') or {}).get('status')" > /home/box/out/after-enter
    panel="' | '.join(x.split(' · ', 1)[1] for x in d['review']['rows'] if 'shop/panel' in x)"
    app dbg "$panel" > /home/box/out/modified
    app do 'chat.click:review:go:specs/shop/panel/spec.md:Requirement: Cart panel' >/dev/null
    sleep 0.6; shot 1b-modified
    app do 'chat.click:review:whole:specs/shop/panel/spec.md:Requirement: Cart panel' >/dev/null
    sleep 0.6; shot 1c-modified-full
    app dbg "$panel" > /home/box/out/modified-full
    app do 'chat.click:review:whole:specs/shop/panel/spec.md:Requirement: Cart panel' >/dev/null
    app do 'chat.click:review:comment:specs/shop/cart/spec.md:Scenario: Place not chosen' >/dev/null
    sleep 0.4
    app type "Say the city too"
    sleep 0.3; shot 2-comment
    app key Return Control_L
    want 'len(d["review"]["comments"])' 1
    sleep 0.3; shot 3-comment-saved
    app dbg "d['review']['blocked']" > /home/box/out/approve-with-comment
    app do chat.click:review:outline >/dev/null
    sleep 0.4; shot 4-outline
    app do chat.click:review:outline >/dev/null
    app do chat.click:review:dismiss >/dev/null
    want 'd["phase"]' idle
    app type "the spec gate"; app key Return
    want 'd["review"]["status"]' ready
    want 'len(d["review"]["comments"])' 1
    app do 'chat.click:review:comment:proposal.md:Why' >/dev/null
    sleep 0.4
    app type "Half a tho"
    want '(d["review"]["editing"] or {}).get("text")' "Half a tho"
    renders=$(app dbg 'd["renders"]')
    echo "// reload" >> "$HERDR_APP_HOME/mods/chat/specreview.js"
    want "d['renders'] < $renders" true
    want 'd["review"]["status"]' ready
    want '(d["review"]["editing"] or {}).get("text")' "Half a tho"
    want 'len(d["review"]["comments"])' 1
    sleep 0.3; shot 4b-reloaded
    app key Escape
    want 'd["review"]["editing"]' null
    app type "And keep it short"
    sleep 0.3; shot 4c-composer
    app do chat.click:review:send >/dev/null
    want 'd["phase"]' idle
    app dbg "d['lastAnswer']" > /home/box/out/changes-answer
    want 'd["composer"]["text"]' ""
    sed -i 's/и «Доступно в 48 клиниках»/и «Доступно в 48 клиниках Москвы»/; s/and «Доступно в 48 клиниках»/and «Доступно в 48 клиниках Москвы»/' "$DIR/specs/shop/cart/spec.md"
    app type "the spec gate again"; app key Return
    want 'd["review"]["status"]' ready
    want 'len(d["review"]["comments"])' 0
    sleep 0.6; shot 5-rereview
    app dbg "d['review']['mode'] + ' ' + ' | '.join(d['review']['rows'])" > /home/box/out/rereview
    printf '\n## Slipped in\n\nAn edit nobody showed.\n' >> "$DIR/proposal.md"
    app do chat.click:review:approve >/dev/null
    want 'len(d["review"]["edited"])' 1
    sleep 0.6; shot 6-edited
    app do chat.click:review:approve >/dev/null
    want 'd["phase"]' idle
    app dbg "d['lastAnswer']['review']['action']" > /home/box/out/approved
    app type "the plan gate"; app key Return
    want 'd["review"]["status"]' ready
    sleep 0.6; shot 7-plan-gate
    app dbg "d['review']['blocked']" > /home/box/out/plan-blocked
    app do chat.click:review:decisions >/dev/null
    sleep 0.5; shot 8-decisions
    app do chat.click:review:pick:0:0 >/dev/null
    app do chat.click:review:pick:1:1 >/dev/null
    want 'd["review"]["blocked"] or ""' ""
    sleep 0.6; shot 9-answered
    app do chat.click:review:approve >/dev/null
    want 'd["phase"]' idle
    app dbg "json.dumps(d['lastAnswer'])" > /home/box/out/plan-answer
    ;;
  check)
    o=/home/box/out
    [ ! -e $o/scene-fail ] || { cat $o/scene-fail; exit 1; }
    grep -q ready $o/after-enter || { echo "FAIL Enter or Esc closed the review"; exit 1; }
    [ "$(cat $o/modified)" = "same | MODIFIED Requirements · same | Requirement: Cart panel · changed · the current spec | Scenario: Tests in the cart · changed | Scenario: Swipe down · removed | Scenario: Open the cart · new" ] || { echo "FAIL the modified requirement: $(cat $o/modified)"; exit 1; }
    grep -q "Scenario: Empty cart" $o/modified-full && ! grep -q removed $o/modified-full || { echo "FAIL its full text: $(cat $o/modified-full)"; exit 1; }
    grep -q "Request changes" $o/approve-with-comment || { echo "FAIL Approve is possible with an unsent comment"; exit 1; }
    grep -q "Say the city too" $o/changes-answer && grep -q "Scenario: Place not chosen" $o/changes-answer || { echo "FAIL the comment lost its text or heading: $(cat $o/changes-answer)"; exit 1; }
    grep -q "And keep it short" $o/changes-answer || { echo "FAIL the composer's text was not sent with the comments: $(cat $o/changes-answer)"; exit 1; }
    [ "$(cat $o/rereview)" = "changes specs/shop/cart/spec.md · changed | specs/shop/cart/spec.md · Scenario: Place not chosen · changed" ] || { echo "FAIL the second review: $(cat $o/rereview)"; exit 1; }
    [ "$(cat $o/approved)" = approve ] || { echo "FAIL not approved: $(cat $o/approved)"; exit 1; }
    grep -q "decision questions" $o/plan-blocked || { echo "FAIL the plan can be approved without its decisions: $(cat $o/plan-blocked)"; exit 1; }
    grep -q '"action": "approve"' $o/plan-answer && grep -q Room $o/plan-answer || { echo "FAIL the plan's approval lost its decisions: $(cat $o/plan-answer)"; exit 1; }
    echo ok
    ;;
  crop) echo '1000:760:270:30' ;;
esac
