import assert from "node:assert/strict";
import test from "node:test";
import {isTpexCloseWindow,isVerifiedTpexCompletedSessionWindow} from "../src/v6/tpex-official-close.ts";
import {tpexCompletedSessionCalendarAsOf} from "../src/v6/tpex-official-close-consumer.ts";

const date="2026-12-14";
const beforeToday=Date.UTC(2026,11,15,1,0,0);
const proof={trading_date:date,source:"TWSE official historical holiday schedule",guessed_calendar_day_substitution:false};
test("verified prior official session is accepted before today's close",()=>{
  assert.equal(isVerifiedTpexCompletedSessionWindow(date,beforeToday,proof),true);
});
test("unverified, mismatched, guessed, future and weekend dates fail closed",()=>{
  assert.equal(isVerifiedTpexCompletedSessionWindow(date,beforeToday),false);
  assert.equal(isVerifiedTpexCompletedSessionWindow(date,beforeToday,{...proof,trading_date:"2026-12-11"}),false);
  assert.equal(isVerifiedTpexCompletedSessionWindow(date,beforeToday,{...proof,guessed_calendar_day_substitution:true}),false);
  assert.equal(isVerifiedTpexCompletedSessionWindow("2026-12-16",beforeToday,{...proof,trading_date:"2026-12-16"}),false);
  assert.equal(isVerifiedTpexCompletedSessionWindow("2026-12-13",beforeToday,{...proof,trading_date:"2026-12-13"}),false);
});
test("existing same-day 14:00 gate is unchanged",()=>{
  assert.equal(isTpexCloseWindow("2026-12-15",Date.UTC(2026,11,15,5,59,0)),false);
  assert.equal(isTpexCloseWindow("2026-12-15",Date.UTC(2026,11,15,6,0,0)),true);
});
test("completed-session calendar upper bound respects Taipei 14:00 close",()=>{
  assert.equal(tpexCompletedSessionCalendarAsOf(Date.UTC(2026,11,15,5,59,0)),"2026-12-14");
  assert.equal(tpexCompletedSessionCalendarAsOf(Date.UTC(2026,11,15,6,0,0)),"2026-12-15");
  assert.equal(tpexCompletedSessionCalendarAsOf(Date.UTC(2027,0,1,1,0,0)),"2026-12-31");
});
