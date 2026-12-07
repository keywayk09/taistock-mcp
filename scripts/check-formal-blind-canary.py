"""Validate the public dry-run canary. Never echo the raw response or price rows."""
import json
import re
import sys
from pathlib import Path

def check(http, body):
    if not isinstance(body, dict):
        return False, {"http_status": http, "failure": "INVALID_RESPONSE"}
    def obj(x):
        return x if isinstance(x, dict) else {}
    def flag(x):
        return x is True
    def token(x):
        # Only bounded contract tokens; do not log free-form upstream error text.
        return x if isinstance(x, str) and re.fullmatch(r"[A-Z_a-z0-9./-]{1,100}", x) else None
    receipt = obj(body.get("canonical_verification"))
    cutoff = obj(body.get("cutoff"))
    rc = obj(receipt.get("cutoff"))
    verification = obj(receipt.get("verification"))
    flags = {key: flag(body.get(key)) for key in
             ("dry_run", "read_only", "formal_blind_eligible", "formal_research_eligible", "scorecard_eligible")}
    positive = obj(body.get("canary"))
    negative = obj(body.get("negative_control"))
    negative_identity = obj(negative.get("canary"))
    def fixed_identity(x, symbol):
        return x.get("symbol") == symbol and x.get("trade_date") == "2026-08-27" and x.get("timeframe") == "1m" and x.get("decision_time") == "10:00:00"
    checks = {
        **flags,
        "positive_control_identity": fixed_identity(positive, "1301"),
        "negative_control_identity": fixed_identity(negative_identity, "2426"),
        "negative_control_verified_denial": flag(negative.get("passed")) and negative.get("formal_blind_eligible") is False and negative.get("eligibility_reason") == "verification_required",
        "cutoff_leakage_validated": flag(cutoff.get("leakage_validated")),
        "cutoff_prefix_completeness": flag(cutoff.get("prefix_completeness")),
        "canonical_formal_blind_eligible": flag(receipt.get("formal_blind_eligible")),
        "canonical_leakage_validated": flag(rc.get("leakage_validated")),
        "canonical_prefix_completeness": flag(rc.get("prefix_completeness")),
        "canonical_accepted_for_research": flag(verification.get("accepted_for_research")),
        "no_rows_or_bars": "rows" not in body and "bars" not in body,
        "policy_matches": body.get("policy") == "NO_ROWS_NO_BARS_NO_POST_DECISION_VALUES",
    }
    summary = {"http_status": http, "status": token(body.get("status")),
               "data_status": token(body.get("data_status")),
               "eligibility_reason": token(body.get("eligibility_reason")),
               "canonical_reason": token(receipt.get("eligibility_reason")),
               "verification_mode": token(verification.get("verification_mode")),
               "negative_control_reason": token(negative.get("eligibility_reason")),
               "failed_checks": [k for k, v in checks.items() if not v]}
    return http == 200 and body.get("status") == "ok" and all(checks.values()), summary

def self_test():
    good = dict(status="ok", dry_run=True, read_only=True, formal_blind_eligible=True,
                formal_research_eligible=True, scorecard_eligible=True,
                cutoff={"leakage_validated": True, "prefix_completeness": True},
                canonical_verification={"formal_blind_eligible": True,
                    "cutoff": {"leakage_validated": True, "prefix_completeness": True},
                    "verification": {"accepted_for_research": True}},
                policy="NO_ROWS_NO_BARS_NO_POST_DECISION_VALUES")
    control = dict(symbol="1301", trade_date="2026-08-27", timeframe="1m", decision_time="10:00:00")
    good["canary"] = control
    good["negative_control"] = dict(canary=dict(control, symbol="2426"), passed=True, formal_blind_eligible=False, eligibility_reason="verification_required")
    assert check(200, good)[0]
    assert not check(200, dict(good, canary=dict(control, symbol="2426")))[0]
    assert not check(200, dict(good, negative_control=dict(good["negative_control"], passed=False)))[0]
    assert not check(200, dict(good, negative_control=dict(good["negative_control"], eligibility_reason="CANONICAL_VERIFICATION_HTTP_503")))[0]
    assert not check(503, good)[0]
    blocked = dict(good, status="blocked", eligibility_reason="CANONICAL_VERIFICATION_HTTP_503",
                   canonical_verification={"eligibility_reason": "PENDING_VERIFICATION"})
    ok, report = check(503, blocked)
    assert not ok and report["eligibility_reason"] == "CANONICAL_VERIFICATION_HTTP_503"
    assert report["canonical_reason"] == "PENDING_VERIFICATION"
    assert not check(200, dict(good, rows=[{"secret_price": 12345}]))[0]
    assert "12345" not in json.dumps(check(200, dict(good, rows=[{"secret_price": 12345}]))[1])
    assert check(503, dict(good, eligibility_reason="private text: 12345"))[1]["eligibility_reason"] is None
    assert not check(200, dict(good, scorecard_eligible="true"))[0]
    assert not check(200, None)[0]
    print("FORMAL blind canary HTTP diagnostics and strict gates: PASS")

if __name__ == "__main__":
    if sys.argv[1] == "--self-test":
        self_test()
    else:
        code = int(sys.argv[1])
        try:
            body = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
        except Exception:
            body = None
        ok, report = check(code, body)
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))
        print("FORMAL_BLIND_PRODUCTION_CANARY_PASS" if ok else "FORMAL_BLIND_PRODUCTION_CANARY_BLOCKED")
        raise SystemExit(0 if ok else 1)
