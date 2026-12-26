#!/usr/bin/env bash
# Manual curl test script for Schoolbackdoor identity endpoints (Stage 11, Step 10).
# WRITTEN, NOT RUN.
#
# Use only on staging or a disposable local server, never on production data.
# Usage:
#   BASE_URL=http://127.0.0.1:3000 bash scripts/manual-identity-curl.sh
#
# Requires: bash, curl, node (for key generation, signing, PoW and JSON parsing).
# The script prints each request, the HTTP status and whether it matched the
# expected status. Review each JSON body for the expected fields shown in comments.

set -u

BASE="${BASE_URL:-http://127.0.0.1:3000}"
WORK="$(mktemp -d)"
PASS=0
FAIL=0

cleanup() { rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT

say() { printf '\n=== %s ===\n' "$*"; }
check() { # check <label> <actual_status> <expected_status> [body_file]
  local label="$1" actual="$2" expected="$3" body="${4:-}"
  if [ "$actual" = "$expected" ]; then
    PASS=$((PASS + 1))
    printf 'PASS: %s -> %s\n' "$label" "$actual"
  else
    FAIL=$((FAIL + 1))
    printf 'FAIL: %s -> %s (expected %s)\n' "$label" "$actual" "$expected"
  fi
  if [ -n "$body" ] && [ -f "$body" ]; then
    printf '  body: %s\n' "$(head -c 400 "$body")"
  fi
}
jget() { # jget <file> <dot.path> -> prints value; simple keys only
  node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const p=process.argv[2].split(".");let v=d;for(const k of p){v=v==null?undefined:v[k];}console.log(typeof v==="object"?JSON.stringify(v):String(v??""));' "$1" "$2"
}
new_key() { # new_key <private-der-file> -> prints SPKI base64url public key
  node -e 'const c=require("crypto"),fs=require("fs");const {publicKey,privateKey}=c.generateKeyPairSync("ec",{namedCurve:"prime256v1"});fs.writeFileSync(process.argv[1],privateKey.export({type:"pkcs8",format:"der"}));console.log(publicKey.export({type:"spki",format:"der"}).toString("base64url"));' "$1"
}
sign() { # sign <private-der-file> <challenge-string> -> base64url P1363 signature
  node -e 'const c=require("crypto"),fs=require("fs");const k=c.createPrivateKey({key:fs.readFileSync(process.argv[1]),format:"der",type:"pkcs8"});console.log(c.sign("sha256",Buffer.from(process.argv[2],"utf8"),{key:k,dsaEncoding:"ieee-p1363"}).toString("base64url"));' "$1" "$2"
}
json_body() { # json_body key1=value1 key2=value2 ... -> builds JSON with string values
  node -e 'const o={};for(const a of process.argv.slice(1)){const i=a.indexOf("=");o[a.slice(0,i)]=a.slice(i+1);}process.stdout.write(JSON.stringify(o));' "$@"
}
pow_json() { # writes solved PoW JSON to $WORK/pow.json
  curl -sS -o "$WORK/pow_ch.json" "$BASE/api/auth/challenge"
  local nonce id diff
  nonce="$(jget "$WORK/pow_ch.json" nonce)"
  id="$(jget "$WORK/pow_ch.json" challengeId)"
  diff="$(jget "$WORK/pow_ch.json" difficulty)"
  local sol
  sol="$(node -e 'const c=require("crypto");const nonce=process.argv[1],d=Number(process.argv[2]);function lz(b){let n=0;for(const x of b){if(x===0)n+=8;else{n+=Math.clz32(x)-24;break;}}return n;}for(let i=0;;i++){const s=i.toString(36);if(lz(c.createHash("sha256").update(nonce+":"+s,"utf8").digest())>=d){console.log(s);break;}}' "$nonce" "$diff")"
  node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));fs.writeFileSync(process.argv[2],JSON.stringify({botChallengeId:d.challengeId,botChallengeNonce:d.nonce,botChallengeSolution:process.argv[3]}));' "$WORK/pow_ch.json" "$WORK/pow.json" "$sol"
}

# POST helper: post <label> <path> <jar-or-"-"> <json-file> <expected-status> <out-file>
post() {
  local label="$1" path="$2" jar="$3" data="$4" expected="$5" out="$6"
  local args=(-sS -o "$out" -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary @"$data")
  if [ "$jar" != "-" ]; then args+=(-c "$jar" -b "$jar"); fi
  local code
  code="$(curl "${args[@]}" "$BASE$path")"
  check "$label" "$code" "$expected" "$out"
}
get_req() { # get_req <label> <path> <jar-or-"-"> <expected-status> <out-file>
  local label="$1" path="$2" jar="$3" expected="$4" out="$5"
  local args=(-sS -o "$out" -w '%{http_code}')
  if [ "$jar" != "-" ]; then args+=(-b "$jar"); fi
  local code
  code="$(curl "${args[@]}" "$BASE$path")"
  check "$label" "$code" "$expected" "$out"
}
delete_req() { # delete_req <label> <path> <jar-or-"-"> <expected-status> <out-file>
  local label="$1" path="$2" jar="$3" expected="$4" out="$5"
  local args=(-sS -o "$out" -w '%{http_code}' -X DELETE)
  if [ "$jar" != "-" ]; then args+=(-b "$jar"); fi
  local code
  code="$(curl "${args[@]}" "$BASE$path")"
  check "$label" "$code" "$expected" "$out"
}

mkdir -p "$WORK"

# ------------------------------------------------------------------
# 1. Challenge, bootstrap, replay rejection, signature check
# ------------------------------------------------------------------
say "1. Bootstrap a new identity (challenge -> bootstrap)"
PUB1="$(new_key "$WORK/key1.der")"
json_body purpose=bootstrap publicKey="$PUB1" > "$WORK/b1.json"
post "POST /api/identity/challenge (bootstrap)" "/api/identity/challenge" "$WORK/jar1" "$WORK/b1.json" 201 "$WORK/r1.json"
# Expected 201: { challengeId, challenge, expiresAt, purpose: "bootstrap" }
CH1="$(jget "$WORK/r1.json" challengeId)"
CHAL1="$(jget "$WORK/r1.json" challenge)"
SIG1="$(sign "$WORK/key1.der" "$CHAL1")"
pow_json
node -e 'const fs=require("fs");const pow=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const b={...pow,challengeId:process.argv[2],challenge:process.argv[3],signature:process.argv[4],publicKey:process.argv[5],deviceLabel:"Manual Phone"};fs.writeFileSync(process.argv[6],JSON.stringify(b));' "$WORK/pow.json" "$CH1" "$CHAL1" "$SIG1" "$PUB1" "$WORK/boot1.json"
post "POST /api/identity/bootstrap" "/api/identity/bootstrap" "$WORK/jar1" "$WORK/boot1.json" 201 "$WORK/rboot1.json"
# Expected 201: { user: { id, handle, displayName }, deviceId, profile: { id }, expiresAt }
# Sets HttpOnly cookies sb_id_access and sb_id_refresh.
DEV1="$(jget "$WORK/rboot1.json" deviceId)"

post "POST /api/identity/bootstrap (replay same payload)" "/api/identity/bootstrap" "-" "$WORK/boot1.json" 400 "$WORK/rboot_replay.json"
# Expected 400: { code: "POW_INVALID" }  (proof-of-work is single use and checked first)

say "2. Bad signature check"
PUB2="$(new_key "$WORK/key2.der")"
json_body purpose=bootstrap publicKey="$PUB2" > "$WORK/b2.json"
post "POST /api/identity/challenge (key2)" "/api/identity/challenge" "-" "$WORK/b2.json" 201 "$WORK/r2.json"
CH2="$(jget "$WORK/r2.json" challengeId)"; CHAL2="$(jget "$WORK/r2.json" challenge)"
pow_json
node -e 'const fs=require("fs");const c=require("crypto");const pow=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const b={...pow,challengeId:process.argv[2],challenge:process.argv[3],signature:c.randomBytes(64).toString("base64url"),publicKey:process.argv[4],deviceLabel:"Bad Sig"};fs.writeFileSync(process.argv[5],JSON.stringify(b));' "$WORK/pow.json" "$CH2" "$CHAL2" "$PUB2" "$WORK/boot_bad.json"
post "POST /api/identity/bootstrap (bad signature)" "/api/identity/bootstrap" "-" "$WORK/boot_bad.json" 401 "$WORK/rbad.json"
# Expected 401: { code: "SIGNATURE_INVALID" }

say "3. Session challenge, single use and replay"
json_body purpose=session deviceId="$DEV1" > "$WORK/s1.json"
post "POST /api/identity/challenge (session)" "/api/identity/challenge" "-" "$WORK/s1.json" 201 "$WORK/rs1.json"
SCH="$(jget "$WORK/rs1.json" challengeId)"; SCHAL="$(jget "$WORK/rs1.json" challenge)"
SSIG="$(sign "$WORK/key1.der" "$SCHAL")"
node -e 'const fs=require("fs");const b={deviceId:process.argv[1],challengeId:process.argv[2],signature:process.argv[3]};fs.writeFileSync(process.argv[4],JSON.stringify(b));' "$DEV1" "$SCH" "$SSIG" "$WORK/sess1.json"
post "POST /api/identity/session" "/api/identity/session" "$WORK/jar1" "$WORK/sess1.json" 200 "$WORK/rsess1.json"
# Expected 200: { user: {...}, deviceId } and new sb_id_access / sb_id_refresh cookies
post "POST /api/identity/session (replay)" "/api/identity/session" "-" "$WORK/sess1.json" 400 "$WORK/rsess_replay.json"
# Expected 400: { code: "CHALLENGE_INVALID" }

# ------------------------------------------------------------------
# 4. Device list and cross-user denial
# ------------------------------------------------------------------
say "4. Device list and cross-user denial"
get_req "GET /api/identity/devices (owner)" "/api/identity/devices" "$WORK/jar1" 200 "$WORK/devlist.json"
# Expected 200: { devices: [ { id, label, current: true, ... } ] }

PUB3="$(new_key "$WORK/key3.der")"
json_body purpose=bootstrap publicKey="$PUB3" > "$WORK/b3.json"
post "POST /api/identity/challenge (user B)" "/api/identity/challenge" "-" "$WORK/b3.json" 201 "$WORK/r3.json"
CH3="$(jget "$WORK/r3.json" challengeId)"; CHAL3="$(jget "$WORK/r3.json" challenge)"
pow_json
node -e 'const fs=require("fs");const pow=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const b={...pow,challengeId:process.argv[2],challenge:process.argv[3],signature:process.argv[4],publicKey:process.argv[5],deviceLabel:"User B Phone"};fs.writeFileSync(process.argv[6],JSON.stringify(b));' "$WORK/pow.json" "$CH3" "$CHAL3" "$(sign "$WORK/key3.der" "$CHAL3")" "$PUB3" "$WORK/boot3.json"
post "POST /api/identity/bootstrap (user B)" "/api/identity/bootstrap" "$WORK/jar3" "$WORK/boot3.json" 201 "$WORK/rboot3.json"
DEV3="$(jget "$WORK/rboot3.json" deviceId)"
delete_req "DELETE /api/identity/devices/:other (user B revokes user A device)" "/api/identity/devices/$DEV1" "$WORK/jar3" 404 "$WORK/rdelete_other.json"
# Expected 404: { error: "Device not found.", code: "DEVICE_NOT_FOUND" }  (same response as a missing device)

# ------------------------------------------------------------------
# 5. Refresh rotation and reuse detection
# ------------------------------------------------------------------
say "5. Refresh rotation and reuse detection"
cp "$WORK/jar1" "$WORK/jar1_old"
code=$(curl -sS -o "$WORK/rrefresh1.json" -w '%{http_code}' -X POST -c "$WORK/jar1_rot" -b "$WORK/jar1_old" "$BASE/api/identity/refresh")
check "POST /api/identity/refresh (rotate)" "$code" 200 "$WORK/rrefresh1.json"
# Expected 200: { refreshed: true, expiresAt, refreshExpiresAt, maxExpiresAt }; sets rotated sb_id_access / sb_id_refresh
code=$(curl -sS -o "$WORK/rrefresh_reuse.json" -w '%{http_code}' -X POST -b "$WORK/jar1_old" "$BASE/api/identity/refresh")
check "POST /api/identity/refresh (old token reuse)" "$code" 401 "$WORK/rrefresh_reuse.json"
# Expected 401: { code: "REFRESH_REUSED" } and the whole token family is revoked
code=$(curl -sS -o "$WORK/rrefresh_dead.json" -w '%{http_code}' -X POST -b "$WORK/jar1_rot" "$BASE/api/identity/refresh")
check "POST /api/identity/refresh (new token after family revoke)" "$code" 401 "$WORK/rrefresh_dead.json"
# Expected 401 (session revoked)

# Use user B for the next flows (user A family is revoked).
say "6. Recovery codes, restore and single use (user B)"
json_body purpose=step_up deviceId="$DEV3" > "$WORK/step.json"
post "POST /api/identity/challenge (step_up)" "/api/identity/challenge" "-" "$WORK/step.json" 201 "$WORK/rstep.json"
STEPID="$(jget "$WORK/rstep.json" challengeId)"; STEPCH="$(jget "$WORK/rstep.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({challengeId:process.argv[2],signature:process.argv[3]}));' "$WORK/rc_req.json" "$STEPID" "$(sign "$WORK/key3.der" "$STEPCH")"
post "POST /api/identity/recovery-codes" "/api/identity/recovery-codes" "$WORK/jar3" "$WORK/rc_req.json" 201 "$WORK/rrc.json"
# Expected 201: { recoveryCodes: [10 codes], remainingCount: 10, totalCount: 10, generatedAt }
CODE1="$(node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(d.recoveryCodes[0]);' "$WORK/rrc.json")"
HANDLE3="$(jget "$WORK/rboot3.json" user.handle)"

PUB5="$(new_key "$WORK/key5.der")"
json_body purpose=recovery publicKey="$PUB5" > "$WORK/rec_ch.json"
post "POST /api/identity/challenge (recovery)" "/api/identity/challenge" "-" "$WORK/rec_ch.json" 201 "$WORK/rrec_ch.json"
RCHID="$(jget "$WORK/rrec_ch.json" challengeId)"; RCHAL="$(jget "$WORK/rrec_ch.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({handle:process.argv[2],code:process.argv[3],publicKey:process.argv[4],challengeId:process.argv[5],challenge:process.argv[6],signature:process.argv[7],deviceLabel:"Restored Phone"}));' "$WORK/restore.json" "$HANDLE3" "$CODE1" "$PUB5" "$RCHID" "$RCHAL" "$(sign "$WORK/key5.der" "$RCHAL")"
post "POST /api/identity/restore/code" "/api/identity/restore/code" "$WORK/jar5" "$WORK/restore.json" 201 "$WORK/rrestore.json"
# Expected 201: { user: { id, handle }, deviceId, remainingRecoveryCodes: 9 } and new session cookies

PUB6="$(new_key "$WORK/key6.der")"
json_body purpose=recovery publicKey="$PUB6" > "$WORK/rec_ch2.json"
post "POST /api/identity/challenge (recovery reuse)" "/api/identity/challenge" "-" "$WORK/rec_ch2.json" 201 "$WORK/rrec_ch2.json"
RCHID2="$(jget "$WORK/rrec_ch2.json" challengeId)"; RCHAL2="$(jget "$WORK/rrec_ch2.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({handle:process.argv[2],code:process.argv[3],publicKey:process.argv[4],challengeId:process.argv[5],challenge:process.argv[6],signature:process.argv[7]}));' "$WORK/restore_reuse.json" "$HANDLE3" "$CODE1" "$PUB6" "$RCHID2" "$RCHAL2" "$(sign "$WORK/key6.der" "$RCHAL2")"
post "POST /api/identity/restore/code (used code)" "/api/identity/restore/code" "-" "$WORK/restore_reuse.json" 401 "$WORK/rrestore_reuse.json"
# Expected 401: { code: "RESTORE_FAILED" }  (same error as unknown handle; code is single use)

say "7. Recovery brute-force limit"
# 11 bad recovery attempts in one loop. The per-identity limit is 10 failures;
# the per-IP limit is 20 failures. A 429 must appear.
for i in $(seq 1 12); do
  PUBX="$(new_key "$WORK/keyx$i.der")"
  json_body purpose=recovery publicKey="$PUBX" > "$WORK/x_ch.json"
  cx=$(curl -sS -o "$WORK/rx_ch.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d @"$WORK/x_ch.json" "$BASE/api/identity/challenge")
  [ "$cx" = "201" ] || { check "recovery brute force stops with 429 (challenge)" "$cx" 429 "$WORK/rx_ch.json"; break; }
  XID="$(jget "$WORK/rx_ch.json" challengeId)"; XCH="$(jget "$WORK/rx_ch.json" challenge)"
  node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({handle:process.argv[2],code:"AAAA-BBBB-CCCC-DDDD",publicKey:process.argv[3],challengeId:process.argv[4],challenge:process.argv[5],signature:process.argv[6]}));' "$WORK/x_restore.json" "$HANDLE3" "$PUBX" "$XID" "$XCH" "$(sign "$WORK/keyx$i.der" "$XCH")"
  rx=$(curl -sS -o "$WORK/rx_restore.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d @"$WORK/x_restore.json" "$BASE/api/identity/restore/code")
  if [ "$rx" = "429" ]; then check "recovery brute force hits 429" "$rx" 429 "$WORK/rx_restore.json"; break; fi
done
# Expected: repeated 401 { code: "RESTORE_FAILED" }, then 429 { code: "RATE_LIMITED" } with Retry-After.

# ------------------------------------------------------------------
# 8. Transfer start, complete and expiry note
# ------------------------------------------------------------------
say "8. Device transfer"
code=$(curl -sS -o "$WORK/rtransfer.json" -w '%{http_code}' -X POST -b "$WORK/jar5" "$BASE/api/identity/transfer/start")
check "POST /api/identity/transfer/start" "$code" 201 "$WORK/rtransfer.json"
# Expected 201: { transferId, pairingCode: "XXXX-XXXX-XXXX", expiresInSeconds: 600, expiresAt }
PAIR="$(jget "$WORK/rtransfer.json" pairingCode)"
PUBT="$(new_key "$WORK/keyt.der")"
json_body purpose=transfer publicKey="$PUBT" > "$WORK/t_ch.json"
post "POST /api/identity/challenge (transfer)" "/api/identity/challenge" "-" "$WORK/t_ch.json" 201 "$WORK/rt_ch.json"
TID="$(jget "$WORK/rt_ch.json" challengeId)"; TCH="$(jget "$WORK/rt_ch.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({pairingCode:process.argv[2],publicKey:process.argv[3],challengeId:process.argv[4],challenge:process.argv[5],signature:process.argv[6],deviceLabel:"Transfer Phone"}));' "$WORK/transfer_complete.json" "$PAIR" "$PUBT" "$TID" "$TCH" "$(sign "$WORK/keyt.der" "$TCH")"
post "POST /api/identity/transfer/complete" "/api/identity/transfer/complete" "$WORK/jarT" "$WORK/transfer_complete.json" 200 "$WORK/rtransfer_done.json"
# Expected 200: { authenticated: true, user: { id, handle }, profile, deviceId } and session cookies
# Reuse the completed pairing code with a fresh key and fresh challenge.
PUBT2="$(new_key "$WORK/keyt2.der")"
json_body purpose=transfer publicKey="$PUBT2" > "$WORK/t_ch2.json"
post "POST /api/identity/challenge (transfer reuse)" "/api/identity/challenge" "-" "$WORK/t_ch2.json" 201 "$WORK/rt_ch2.json"
TID2="$(jget "$WORK/rt_ch2.json" challengeId)"; TCH2="$(jget "$WORK/rt_ch2.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({pairingCode:process.argv[2],publicKey:process.argv[3],challengeId:process.argv[4],challenge:process.argv[5],signature:process.argv[6],deviceLabel:"Transfer Phone 2"}));' "$WORK/transfer_reuse.json" "$PAIR" "$PUBT2" "$TID2" "$TCH2" "$(sign "$WORK/keyt2.der" "$TCH2")"
post "POST /api/identity/transfer/complete (reuse code)" "/api/identity/transfer/complete" "-" "$WORK/transfer_reuse.json" 400 "$WORK/rtransfer_reuse.json"
# Expected 400: { code: "TRANSFER_INVALID" }  (fresh challenge, already completed pairing code)
# Expiry test: start a new transfer, wait more than 600 seconds (10 minutes), then call complete.
# Expected after expiry: 400 { code: "TRANSFER_INVALID" } and the transfer row becomes "expired".

# ------------------------------------------------------------------
# 9. Legacy claim
# ------------------------------------------------------------------
say "9. Legacy claim"
LEGACY_USER="@manual_legacy_$(node -e 'console.log(require("crypto").randomBytes(3).toString("hex"))')"
LEGACY_PASS='ManualPass!2024#Aa'
pow_json
node -e 'const fs=require("fs");const pow=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const b={...pow,username:process.argv[2],password:process.argv[3],confirmPassword:process.argv[3],acceptTerms:true,idempotencyKey:"manual-"+Date.now()};fs.writeFileSync(process.argv[4],JSON.stringify(b));' "$WORK/pow.json" "$LEGACY_USER" "$LEGACY_PASS" "$WORK/reg.json"
post "POST /api/auth/register (legacy account)" "/api/auth/register" "$WORK/jarL" "$WORK/reg.json" 201 "$WORK/rreg.json"
# Expected 201: { user: { id, role: "student" }, token }
PUBL="$(new_key "$WORK/keyL.der")"
json_body purpose=claim publicKey="$PUBL" > "$WORK/l_ch.json"
post "POST /api/identity/challenge (claim)" "/api/identity/challenge" "-" "$WORK/l_ch.json" 201 "$WORK/rl_ch.json"
LID="$(jget "$WORK/rl_ch.json" challengeId)"; LCH="$(jget "$WORK/rl_ch.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({username:process.argv[2],password:process.argv[3],publicKey:process.argv[4],challengeId:process.argv[5],challenge:process.argv[6],signature:process.argv[7],deviceLabel:"Claimed Phone"}));' "$WORK/claim.json" "$LEGACY_USER" "$LEGACY_PASS" "$PUBL" "$LID" "$LCH" "$(sign "$WORK/keyL.der" "$LCH")"
post "POST /api/identity/claim-legacy" "/api/identity/claim-legacy" "$WORK/jarL2" "$WORK/claim.json" 201 "$WORK/rclaim.json"
# Expected 201: { authenticated: true, claimed: true, user: { id, handle }, profile, deviceId } and session cookies
# New accounts already use Argon2id; old legacy scrypt hashes are upgraded to Argon2id on claim.
post "POST /api/identity/claim-legacy (replay)" "/api/identity/claim-legacy" "-" "$WORK/claim.json" 400 "$WORK/rclaim_replay.json"
# Expected 400: { code: "CHALLENGE_INVALID" }
PUBL2="$(new_key "$WORK/keyL2.der")"
json_body purpose=claim publicKey="$PUBL2" > "$WORK/l_ch2.json"
post "POST /api/identity/challenge (wrong password)" "/api/identity/challenge" "-" "$WORK/l_ch2.json" 201 "$WORK/rl_ch2.json"
LID2="$(jget "$WORK/rl_ch2.json" challengeId)"; LCH2="$(jget "$WORK/rl_ch2.json" challenge)"
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({username:process.argv[2],password:"WrongPass!2024#Zz",publicKey:process.argv[3],challengeId:process.argv[4],challenge:process.argv[5],signature:process.argv[6]}));' "$WORK/claim_wrong.json" "$LEGACY_USER" "$PUBL2" "$LID2" "$LCH2" "$(sign "$WORK/keyL2.der" "$LCH2")"
post "POST /api/identity/claim-legacy (wrong password)" "/api/identity/claim-legacy" "-" "$WORK/claim_wrong.json" 401 "$WORK/rclaim_wrong.json"
# Expected 401: { code: "CLAIM_FAILED" }  (same error and status as an unknown username)

# ------------------------------------------------------------------
# 10. Privilege rules
# ------------------------------------------------------------------
say "10. Privilege rules"
get_req "GET /api/admin/dashboard (no cookie)" "/api/admin/dashboard" "-" 401 "$WORK/radmin_anon.json"
# Expected 401: { error: "Authentication required." }
get_req "GET /api/admin/dashboard (student identity)" "/api/admin/dashboard" "$WORK/jar3" 403 "$WORK/radmin_student.json"
# Expected 403: { code: "INSUFFICIENT_PRIVILEGES" }
get_req "GET /api/mod/dashboard (student identity)" "/api/mod/dashboard" "$WORK/jar3" 403 "$WORK/rmod_student.json"
# Expected 403: { code: "INSUFFICIENT_PRIVILEGES" }
get_req "GET /api/auth/mfa/status (student identity)" "/api/auth/mfa/status" "$WORK/jar3" 403 "$WORK/rmfa_student.json"
# Expected 403: { error: "Forbidden. This operation requires: admin, moderator" }

# ------------------------------------------------------------------
# 11. Account deletion
# ------------------------------------------------------------------
say "11. DELETE /api/account"
delete_req "DELETE /api/account (student identity, no body)" "/api/account" "$WORK/jar3" 400 "$WORK/rdel_noconfirm.json"
# Expected 400: { error: "Please confirm account deletion with confirmation: DELETE." }
printf '{"confirmation":"DELETE"}' > "$WORK/del.json"
code=$(curl -sS -o "$WORK/rdel.json" -w '%{http_code}' -X DELETE -H 'Content-Type: application/json' -b "$WORK/jar3" --data-binary @"$WORK/del.json" "$BASE/api/account")
check "DELETE /api/account (confirmed)" "$code" 200 "$WORK/rdel.json"
# Expected 200: { success: true, status: "permanently_erased", signedOut: true } and cleared cookies
get_req "GET /api/identity/devices (old session after deletion)" "/api/identity/devices" "$WORK/jar3" 401 "$WORK/rdel_after.json"
# Expected 401

say "Summary"
printf 'Passed: %s  Failed: %s\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
