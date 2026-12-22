# TPEx exact-date transport repair — 2026-12-21 handover

- Root cause evidence: 2026-12-18 relay COMPLETE (institutional 882, margin 930, sbl 940/940, ROC route). 2026-12-21 daytime roster commit 060e1ac only; evening schedules produced no relay publish and no 2026-12-21 manifest before repair. Official direct endpoints intermittently timed out / redirected; margin OpenAPI was stale at 2026-12-18, so exact-date gate correctly rejected it. Actions quota (Dec 4,351 min total, taistock-mcp 2,351) is a contributing constraint but not proven as sole cause: the post-merge relay run executed and published.
- Repair: PR #291 merged as 4b2ac6d (branch repair/tpex-exact-date-transport-20261221, head ce148b2). Three files only: relay workflow, watchdog workflow, src/v6/tpex-cloudflare-transport.ts. Proven ROC query retained; Gregorian fallback only on bounded transport failure (redirect-to-errors / 429 / 5xx / network), exact-date validation unchanged, endpoint recorded in manifest.
- Live verification: relay branch commit 679f004 (2026-12-21T13:21Z), manifest 2026-12-21 COMPLETE, capture_errors empty. Institutional 891 rows via Gregorian fallback endpoint, margin 930 via ROC, sbl_balance 940 and sbl_volume 1018 via official CSV. This proves fallback switching and recovery.
- Full-market readback: TWSE T86 1,360 rows + TPEx institutional 891 rows = 2,251 rows exact-date 2026-12-21; TOP10 foreign/trust buy/sell and 5 green + 5 red cards produced in daily TXT.
- Remaining: production Worker deploy dispatched by merge trigger; deployment receipt to be confirmed in Actions/Cloudflare. Quota discipline: watchdog every-5-min and duplicate CI remain largest levers; do not revive closed-project tests. US$0 maintained.

## 2026-12-21 evening — full daily report + quota throttle (locked baseline)

- Locked (user-confirmed, do not redo): PR #291 merged, Cloudflare deploy #348, Relay #494, Watchdog #259, engine READY/COMPLETE, ex-ETF institutional TWSE 1,086 + TPEx 772 = 1,858, four TOP10 read back, margin 1,877, manifest COMPLETE capture_errors empty.
- Full formal TXT v2 produced (new file, history not overwritten): four merged TWSE+TPEx TOP10 excluding ETF/leveraged/inverse (4-digit ordinary shares), close/change/sector/chip interpretation per name, 5 green + 5 red + 5 margin yellow cards, TAIEX 39,520.69 (+2.82%), TPEx index 304.80 (+1.55%), TWSE turnover NT$753.65B total / TPEx NT$141.39B, TWSE institutional amounts foreign +NT$50.56B / trust +NT$4.18B / dealers +NT$9.78B (official BFI82U); TPEx amounts close-price estimates labelled as such.
- Autonomous operation: GPT reads the diamond engine official data package first (relay manifest COMPLETE = data ready); no extra Actions when official data is normal; reuse captured data, refill only missing parts; Relay/Watchdog recovery retained. Gap: system-side autonomous TXT generation not yet proven — 2026-12-22 post-close acceptance scheduled 23:40 Taipei to verify manifest + autonomous TXT + fallback evidence.
- Quota throttle prepared (workflow install via authorized channel pending): deploy watchdog */5 -> */30 (2,016 -> 336 runs/week, -83%; worst-case recovery detection delay 5 -> 30 min, relay/watchdog chip recovery unchanged); ci.yml paths + concurrency cancel-in-progress + timeout 15. OHLC side separate: 19 corrected workflow originals from round 35 await authorized install; OHLC core untouched. US$0 maintained.
- Not yet done: throttle workflow install, 12/22 autonomous TXT acceptance. Do not claim closure before those evidences.

## 2026-12-21 night — throttle install attempt and closeout gate

- Locked baseline unchanged (do not redo): PR #291, Cloudflare deploy #348, Relay #494, Watchdog #259, READY/COMPLETE, ex-ETF institutional 1,858, margin 1,877, manifest COMPLETE capture_errors empty, 12/21 full TXT v2.
- Install attempt via existing GitHub App channel: created empty branch `chore/actions-throttle-20261221` at main `09567ab`, then `push_files` for `.github/workflows/deploy-cloudflare-watchdog.yml` (prepared sha256 `e73b8928b6dc15b03ba938303934a324f603fe7004a91fb005921a8a9e015408`, cron `*/5` -> `*/30` only) and `.github/workflows/ci.yml` (prepared sha256 `98866f8c0186d7838283b8184781b924c1711c00150cca07b0654bd9e126d189`, paths + concurrency cancel-in-progress + timeout-minutes 15 on all 3 jobs; type-check/test:research/wrangler dry-run and family startup gates retained). GitHub returned `403 Resource not accessible by integration` at tree creation. Readback: branch and main both still `09567ab`; watchdog on main still `*/5`, ci still without the throttle fields. No workflow was installed by this channel; do not claim otherwise.
- Owner/GPT authorized-channel install (minimum steps): copy the two prepared originals to the same `.github/workflows/` paths on a branch from current main, verify sha256 above and diff scope, open PR, keep required CI/security/merge conditions, merge through the formal channel, then read back main cron `*/30`, ci paths/concurrency/timeout, and that Relay/daily report/deploy recovery workflows are unchanged. Daily market/report/Relay priority and US$0 maintained.
- Acceptance schedule confirmed: `diamond-daily-report-1222-acceptance`, 2026-12-22 23:40 Asia/Taipei, enabled, covering 12/22 manifest/exact-date, autonomous complete TXT, fallback evidence, and throttle install state (diamond and OHLC separately).
- Closeout gate: diamond daily-report project closes only after throttle install readback AND 12/22 autonomous TXT/data acceptance pass. Tonight is not closure.

## 2026-12-21 節流安裝合併（21:54 後）

- GPT 透過既有 GitHub 連線將 Watchdog 節流寫入分支 `chore/actions-throttle-20261221`（commit `626f441`，唯一差異 cron `*/5`→`*/30`）。
- ci.yml 節流原檔逐字保存至 `docs/actions-throttle/ci.yml`（commit `634ba98`，blob `c788eb4920d1001d0b78b53f22b261f453c632db`，SHA-256 `98866f8c0186d7838283b8184781b924c1711c00150cca07b0654bd9e126d189`），供 GPT 直接安裝至 `.github/workflows/ci.yml`；ci.yml 本身尚未安裝，不得宣稱已安裝。
- PR #292 合併為 main `8eab176`；main 讀回 Watchdog cron `*/30`、docs ci.yml blob 一致。PR 檢查：single-writer success、family gates skipped、type-check failure（38s，run 50816073296；本 PR 僅 cron＋docs、未觸 src/tests/scripts/package，失敗原因 annotation 我方讀不到，待 GPT 查核；合併未被必要條件擋下）。
- 12/22 23:40 自主日報驗收排程保留。鑽石日報結案待 ci.yml 安裝讀回＋12/22 驗收通過。US$0，spending limit 仍未驗證。


## 附錄102（2026-12-21 22:06 後追加；母本附錄101不在本 repo 可搜尋範圍，逐位元組母本保留待 GPT 側核對，本文件僅尾部追加、未刪減歷史）

- 鑽石 R12：Run 50816073296 test:research ERR_ASSERTION 根因為既有測試仍要求 Watchdog cron */5（GPT 原始日誌確認，非額度拒絕）。修正 tests/deploy-cloudflare-workflow.test.ts 單行斷言 */5→*/30（commit 1743620，PR #293，mergeable clean 後合併 main 6d8ff85，main 讀回 blob ddc3d7d）。
- ci.yml 節流原檔（docs/actions-throttle/ci.yml，SHA-256 98866f8c…d189）安裝至 .github/workflows/ci.yml 實測 403（GitHub App 無 workflows 權限），尚未安裝；diff 僅 paths/concurrency/timeout15，必要檢查（type-check/test:research/wrangler dry-run/family gates）完整保留，待 GPT 安裝讀回。
- OHLC：PR #593 main 8bc3896 19 workflow 節流保留；Run 50815612628 原始日誌我方讀不到（無 Actions run 工具、status 403），根因未證實，不反覆重試，待 GPT 日誌。
- Billing spending limit 我方無法讀取，未假設已設定；US$0 維持。
- 12/22 23:40 自主日報驗收保留；通過後鑽石日報正式結案。OHLC 主線獨立。

## 附錄102 續（2026-12-21 22:15 台北，權限阻塞處置）
- PR #293/main 6d8ff85 Watchdog 測試斷言修正鎖定，不重做。
- ci.yml 節流原檔 docs/actions-throttle/ci.yml 與現行 .github/workflows/ci.yml 逐行 diff 已核對：僅新增 push/PR paths、concurrency cancel-in-progress、三 job timeout-minutes 15；type-check/test:research/wrangler dry-run/family gates 全保留。
- GitHub connector 文件證實：App user token 無 OAuth scope 可升級，存取由 App 權限＋repo 選取決定；workflows 寫入屬 App 權限，用戶重新授權/repo 選取無法解除。解除管道為具 workflows 權限的既有連線（GPT）或用戶瀏覽器登入 GitHub 網頁編輯。未重複嘗試已知 403 寫入。
- 12/22 23:40 自主日報驗收保留。ci 安裝合併讀回後、驗收通過才結案。

## 附錄102 續（2026-12-21 22:30 台北，ci 節流安裝合併）
- 瀏覽器管道（用戶登入 GitHub）將節流 ci 安裝至 .github/workflows/ci.yml，分支 chore/ci-throttle-install-20261221 HEAD e499707，PR #294。
- 核對：diff 1 檔 +27/-2，push/PR paths、concurrency cancel-in-progress、三 job timeout-minutes 15 生效，type-check/test:research/wrangler dry-run/family gates 保留。揭露：分支 blob 0a5137f 與 docs 原檔 blob c788eb4 非逐字一致，差異僅 2 行 curl 輸出由 `> /tmp/oauth-kv-list.json` 改 `-o /tmp/oauth-kv-list.json`（功能等價）；其餘與原檔一致。
- PR checks：combined status pending、total_count 0（checks 未啟動，疑同帳號 billing/spending limit 拒絕），不宣稱 CI 綠燈；mergeable_state unstable 但無 required checks 阻擋。
- PR #294 已合併，merge commit 7bbd98b；main 讀回 .github/workflows/ci.yml blob 0a5137f，paths/concurrency/timeout 確認生效。
- 12/22 23:40 自主法人日報驗收排程保留啟用；驗收通過後鑽石日報工程結案。未改核心、未重複部署、US$0。

## Billing 查核（2026-12-21 22:38–22:40 Asia/Taipei，瀏覽器唯讀稽核）

- 方案 GitHub Free $0/month；Actions included 2,000 minutes/month；計費週期 Dec 1–31, 2026；頁面顯示 Resets in 11 days（無確切時間）。
- Included compute $12 used of $12 已用滿；Actions Linux 已用約 4,391→4,396 分鐘（稽核期間即時增加），Gross 約 $26.35、Billed $0.00；Amount to be billed $0，Next payment date「-」。
- Budgets 5 個（Actions/Codespaces/Copilot/Packages/Git LFS）皆 Amount $0、Status「Usage blocked — 100%」；無獨立 spending limit 欄位。
- Billing/Plans/Payment 頁無 payment failure/past due/restriction 橫幅、無欠款、無已存付款方式。
- 結論：Runner 拒絕為免費額度耗盡＋$0 budget 阻擋，非付款異常；US$0 限制實際生效。禁止提高付費上限/升級/新增付費服務/反覆觸發 Actions；額度恢復後沿用既有自主排程及斷點接續主線。
- Repo Actions 分鐘：taistock-mcp 2,396、tv-papertrader 1,959；gross metered tv-papertrader $18.28、taistock-mcp $14.35、ai-toolbox $0.17、claude-fable5 $0.07。Workflow 層級排行頁面未顯示。

## 2026-12-21 23:01 台北 本機主線集中完成（Actions 額度耗盡期間）

- 盤點：OHLC main `8bc3896`、工程分支 `d586b273`、附錄102 blob `0a803a6`；鑽石 main `47c6489`、接力 blob `5a81e4b`。本機 `ohlc-takeover/repo` 非 git clone（無 data canonical），系統 Python 無 duckdb/polars/pyarrow，venv 有 DuckDB 2.0.1 / Polars 2.2.0。
- Cloudflare：Worker health 12/21 phase DONE 16:45 台北，TXF raw done（1m 1,138 / 5m 228 / 1D 1，TXF202701）、indicators done，discovery enqueued 2、queue pending 119,357 / retry 222 / isolated 26、account_sample OBSERVED、day-verified 未授權 401；6588 deferred PARTIAL。Cloudflare billing/額度 connector 403 讀不到，不作保證；Analytics 當日 requests 155。
- TXF 本機世代驗證：種子 sha256 `44db233745aaca2121909a193e4c318a4a898cfd630a00e5163cff11ae1ab02c`，53 Parquet ZSTD manifest 0 mismatch，1m 3,871,099 / 5m 772,555 / 1D 6,389（2001-01-02–2026-12-18），重複 0，指標非空率近 100%、暖機旗標 0；checkpoint 演練 ADOPTED→UNCHANGED hash 不變；12/21 未入世代，待 DAY_VERIFIED。查詢範例 `hidden_files/txf-readonly-query-examples-20261221.md`。注意：`research-indicator-rows.mjs` 本機舊版不支援 txf1d，正式 repo 需核對版本一致。
- 個股：canonical 只在 GitHub（1d 2026 年 511 檔；1m 157 天 / 5m 179 天至 12/18，缺口 12/15 等誠實記錄）；母版 405,031 歷史全量與 canonical 現行範圍不相等；本機僅樣本世代 464 筆 2 檔 SAMPLE，指標抽查 100%，全量世代待 sparse checkout 或 Actions 發布。查詢範例 `hidden_files/stock-readonly-query-examples-20261221.md`。
- 量化電腦：Tailscale Not connected，VM 未 enroll，需用戶核准加入，未自行嘗試；其他主線已繼續。
- 排程：12/22 23:40 與 2027-01-01 09:00 皆 enabled，未修改。
- 本機完成 vs 待發布：TXF 世代/查詢本機完成，GitHub 正式發布（種子上傳/分支合併/workflow 安裝/首次同步/三方驗收）待 Actions 恢復；個股全量世代待 canonical materialize 或 Actions。禁止觸發 Actions、US$0 維持。

- 2026-12-21 23:xx OHLC 個股母版 405,031 筆已取得驗證並建本機全量 Parquet 世代（至 2026-12-17），GitHub 發布待 Actions 額度恢復；鑽石主線不變，12/22 23:40 驗收保留。

## 2026-12-22 00:0x Asia/Taipei OHLC 增量銜接同步（鑽石唯讀相容）

- OHLC 個股日K v2 本機世代 405,539 筆至 2026-12-18（DAY_VERIFIED 增量 508 筆接入；12/21 507 筆 PARTIAL 未接入）；母版 vs canonical 重疊 167,555 列逐列對帳零差異。TXF 世代鎖定不重做。
- 個股分鐘 2026-12-18 首段（1m 94,619／5m 25,123 列）本機 Parquet+ZSTD 建成；其餘月份待 bulk materialize／Actions 恢復。
- DuckDB 唯讀查詢對新世代實測通過；鑽石/GPT/家人三方實際驗收保留正式發布後。12/22 23:40 自主日報驗收排程保留；US$0、未觸發 Actions。

## 附錄102追加：private Release 持久備份完成（2026-12-22 00:13 Asia/Taipei）

- 三個 private Release 持久備份已上傳並驗證（瀏覽器登入上傳，未觸發 Actions）：
  - `ohlc-txf-parquet-seed-v1`：`txf-parquet-v1.tar.gz`，118,145,352 bytes，sha256 `44db2337…ab02c` 吻合。
  - `ohlc-stock-1d-parquet-v2-20261221`：`parquet-stock-1d-v2-local.tar.gz`，36,730,573 bytes，sha256 `8e8c138a…ab42`，附鎖定 manifest json。
  - `ohlc-stock-minute-parquet-v1-20261221`：2,641,114 bytes，sha256 `abc0f787…f590`。
- VM 外副本完成，持久保存風險解除；本機世代 ≠ GitHub 正式發布，正式發布／分支合併／首次自主同步／三方唯讀驗收仍待 2027-01-01 09:00 Actions 額度恢復後依斷點執行。維持 OHLC 07.6／TXF、鑽石 R12、US$0，暖機旗標維持 0。

## 同步段（2026-12-22 01:xx Asia/Taipei，OHLC 分鐘/額度/指標接線）

- OHLC 分鐘世代 v2 本機建成：完整月 5m 2026-03/04/05＋1m 2026-04/05 合計 479,889 列/4,181 檔 missing 0，另 2026-12-18 partial 沿用 v1；tarball sha256 `640caaed…c50`＋SHA256SUMS 待 VM 外上傳；缺口 1m 2026-05-11/12/13、2026-12-15 未偽造，06–12 月待 Actions 重置 bulk。暖機旗標 0、本機世代≠正式發布。
- 額度：GitHub Free 2,000 分鐘用滿、$0 budgets blocked 約 2027-01-01 重置，禁觸發 Actions；Cloudflare 用量 403 讀不到不保證；Fugle 無用量端點。Health 12/21 DONE/PARTIAL（6588 error）、佇列 pending 119,357/retry 222/isolated 26 夜間零推進、12/15 入列無證據（enqueued 僅 2，v1 manifest 措辭已 errata 更正）。
- 指標/查詢：5m 指標 20 欄就緒（非空率與暖機差如 OHLC 附錄102），1m 無指標為正式設計；DuckDB 唯讀查詢對分鐘 v2＋個股日K v2＋TXF 實測通過，鑽石/GPT/家人三方實際驗收保留正式發布後。增量 checkpoint 演練中斷續跑/UNCHANGED/CONFLICT 通過。
- 鑽石主線不變：18:00 日報/23:40 驗收排程 enabled 未修改；US$0、未觸發 Actions、歷史不刪減。

## 同步段（2026-12-22 02:1x Asia/Taipei，OHLC 6–7月整包批量＋本輪七項）

- (1) 個股分鐘 2026-06/07 逐檔抓取停止，改整包批量路徑（用戶明示：一個大資料夾一次允許、不要逐檔卡；絕不逐檔 get_file_contents）。斷點保存：計劃 12,171 檔（5m 06月1,875/07月5,832、1m 06月1,999/07月2,465）；本機已取得 2,669 檔（5m 06月1,831/1,875 缺44、約95,594列；1m 06月838/1,999 缺1,161、約186,666列、至06-12部分；07月兩 tf 皆0），checkpoint fetched 2,600/requests 3,233/failed 584、cap 6,000 未達、stop_reason null，原始檔保留不重抓（`stock-minute-bulk-20261222/raw/`＋`fetch-checkpoint-20260607.json`＋`BULK-CHECKPOINT-20261222.md`）。既有 private Release 僅 TXF 種子/個股日K v2/分鐘 v1（2026-12-18段），不含6–7月分鐘；本機 gh5m 快取214檔（2026-07-13..31、每日5–20檔子集、格式不同）不能補 canonical 全量。合法批量路徑＝主代理瀏覽器登入下載 tv-papertrader 預設分支整包 archive（`https://github.com/keywayk09/tv-papertrader/archive/refs/heads/main.zip`，或 Code→Download ZIP），解包後取 `data/OHLC/tw/{1m,5m}/2026/{06,07}/`，與本機已取得檔對帳後只補缺口9,502檔；整包含全量分鐘（5m約180天/1m約158天至12月、後段約508檔/日），預估壓縮約0.3–0.8GB（依本機檔均量與 gzip 比推估，未實測）、解包數GB，本機可用空間約147GB。無整包前不逐檔續抓。
- (2) V61 一次性控制器硬編 2026-08-13、45分鐘覆蓋失敗 exit1、無 schedule、最新執行日誌讀不到未證實，不建議再 dispatch；另 repo env 有 token-like 片段，建議 Owner 輪替（未讀值）。
- (3) Cloudflare GraphQL 用量已取得、403 未重現；12/21 DO rowsWritten 11.9%、KV write 16.6%、其餘 <4%，遠低免費額度。
- (4) Fugle 額度未知；Worker 側 120/24h pace 計量、本機 helper 無計量；停非必要外部回補，不停本機運算。
- (5) 佇列零推進證實為 pace cap 設計（written 6,064＋預留4,000>10,000，next_at 台北12/22 08:00）；08:00 slice 符合每日優先規範（閘門 wait）；raw kind 預測修正 patch 本機保存待部署。
- (6) 162列可合法因果補算；修正段972列 LOCAL_CORRECTION_ONLY 已產出，未覆寫原世代。
- (7) 排程四項 enabled 未修改；US$0；未觸發 Actions；未新增金鑰/架構；歷史不刪減。

## 同步段（2026-12-22 02:18–09:28 Asia/Taipei，OHLC 兩輪八項成果合併；OHLC 附錄102 已於 35b6e5e 寫入，本段補鑽石側同步）

### 第一輪（02:18 八項，含後續狀態更新）
- (1) 整包批量完成：ZIP 454,001,655 bytes sha256 `26953054…e98f6`，白名單解壓 103,815 檔，敏感名 2 檔僅計數未落盤，ZIP 驗證後刪除；未逐檔讀取。
- (2) 對帳補 101,146 檔（6–7月缺口 9,502 全補、08–12月 +91,644），overlap identical、conflicts 0；v3 世代 12,078,429 列 19 segments；v3 tarball sha256 `372f599c…b7cc` 已分 6 段上傳 private pre-release `ohlc-stock-minute-parquet-v3`，digest 全吻合。
- (3) Cloudflare GraphQL 用量全 SAFE（Workers 429/100k、DO read 3.35%、written 11.9%、KV write 17.5%），預留 20–30% 不變。
- (4) pace 動態縮小 patch 13/13 PASS，部署待額度恢復，cap/bulk 決策待 Owner/GPT。
- (5) V61 已由瀏覽器 UI 停用（disabled manually），未 dispatch。
- (6) env MANUAL_PATH 硬編長值 5 檔共用唯一閘門，分級像有效憑證（高）、是否仍有效未驗證，不引述值。
- (7) 972 列修正段鎖定 sha256 `dc757ed0…b0dba` 唯讀未覆寫。
- 早盤驗收 09:11：12-21 DONE/PARTIAL、6588 error、discovery enqueued 仍 2、佇列 119,357 零推進（pace cap 設計）、day-verified 401、fdd596d 部署未證實、12/15 入列未證實。

### 第二輪（09:18 八項）
- (1) 鎖定清單實測全相符 0 不符：TXF 1m 3,871,099/5m 772,555/1D 6,389（seed `44db2337…ab02c`）、日K v2 405,539（`8e8c138a…ab42`）、分鐘 v3 12,078,429（`372f599c…b7cc`，6 parts 逐一相符）。
- (2) 5m 指標空白因果重算完成：全空 800,087 列（09月 197,324、10月 473,652、11月 127,603、其他 1,508），成因整日 raw 補入指標未跑；09月底前 state 跳過空白日、11-09 起已 include-all。修正段 1,043,788 列（filled 800,087＋suffix 243,701）sha256 `21e1c8b1…b3b3`，508/509 檔邊界 exact，原始封存未覆寫，tar.gz 73MB 待上傳，canonical 發布待額度重置正式 pipeline。
- (3) 缺口盤點：GitHub 整合完成≠全部歷史回補完成；分鐘現有約規格全量 11%（推估），剩餘約 869,676 來源檔/100,331,339 列（推估）；2025 日K 缺約 74,286 列為最大日K缺口；12/15 三者同缺。
- (4) pace v2：budget=min(q,本機cap剩餘,帳戶headroom)，headroom 扣每日/TXF預留＋安全緩衝5%，stale fail-closed，測試 30/30 PASS，本機保存待部署。
- (5) PR #593/8bc3896 19 workflow 節流沿用不重做；未發布四項（rankings/個股Parquet/TXF/分鐘 workflow）斷點清單就緒，前置 workflows 權限＋額度約 2027-01-01 重置。
- (6) 收盤查核基準 09:19：health 200、6588 error PARTIAL、佇列 119,357、enqueued 2、day-verified 401；16:50 查核清單就緒。
- (7) Env 精確化：V58 三支無 schedule 無依賴，建議與 V61 一併 UI 停用；handler 注入腳本不在正式建置鏈（grep 0 命中），分級維持可能仍有效；Owner 清單定版（停入口→移除/secret→部署→驗舊路徑404→可選清史）。
- (8) 本接力一次性批量寫入；排程保留、未觸發 Actions、US$0、歷史不刪減。斷點：修正段 tar.gz 上傳、V58 UI 停用（Owner/瀏覽器）、額度重置後部署 fdd596d＋pace v2＋指標 canonical 重算＋正式發布三方驗收、佇列 cap/bulk 決策。

## 同步段（2026-12-22 10:04 輪 Asia/Taipei）

- (1) 6597 邊界標記結案：state 種子偏移衰減至尾列 ~8e-6，後續以修正段 state 續算。
- (2) 批量來源結論：無合法免費整包 2023 分鐘；Fugle 分K 自 2023-05-23 起、2,044 次年切片待決策；2023 年初缺口三選一待決。文件 `bulk-source-candidates-20261222.md`。
- (3) 2025 日K增補 54,489 列：TWSE 全補；TPEx 45/212 斷點待夜間續跑 19,325 pair；重疊 22,846 列 100% 一致；合併世代須全期指標重算。
- (4) Pace v2 沿用，測試 30/30。
- (5) tag 觸發查核：0 支 tags 觸發、7 支 paths-only；剩餘風險 3 支未停用（`v61-fugle-actions-probe`／`v62-proxy-probe`／`v64-stop-legacy-recovery`）；首選既有 release 加資產。
- (6) Env Token Owner 輪替清單定版：停用≠撤銷；不輸出憑證。
- (7) 排程 16:50／18:00／23:40 保留未修改；US$0；docs 零 Actions 觸發；歷史不刪減。

## 用戶決策：分鐘起始規格改 2023-05-23（2026-12-22 11:10 Asia/Taipei）

- 用戶明示接受 2023-01～2023-05-22 個股分鐘缺口，改規格：個股分鐘起始規格由 2023-01-03 改為 **2023-05-23**（Fugle 歷史分K可得起點）；該期間不再列規格內缺口、不追補、付費源不採用（US$0）。
- Fugle 年切片抓取（2023-05-23 起）尚未批准，本決策不含抓取授權，未批准前不抓資料；批准後先小批驗證配額、只抓 1m 本地衍生 5m。
- 日K 規格不變（2023-01-03 起），2025 日K 缺口補足照原計畫。
- 本機文件已更新：gap-report-20261222.md §8、bulk-source-candidates-20261222.md 決策段。未觸發 Actions、未抓資料、歷史不刪減。

## 規格鎖定十一項（2026-12-22 15:55 Asia/Taipei，用戶鎖定）

- 用戶鎖定：(1) 日K 2023/01/03 起；(2) 個股 1m/5m 2023/05/23 起；(3) TXF 全歷史日夜盤銜接；(4) Parquet+ZSTD；(5) GitHub Private Release 持久備份確認授權後執行、授權阻塞先建合法持久副本不得僅依賴 VM；(6) 指標自動計算、歷史因果重算；(7) 每日自主抓取增量、歷史回補、斷點續跑；(8) GPT/Muse/鑽石/家人唯讀銜接、權限隔離、授權限制；(9) GitHub/Cloudflare/Fugle 額度每日優先、歷史用安全剩餘；(10) US$0；(11) 品質安全版本完整接力。本機暫存≠正式交付、不縮減、不新增版本架構。
- 規格鎖定文件：本機 `workspace/goals/ohlc-07-6-txf/hidden_files/spec-lock-20261222.md`（十一項原文要點＋現況對照表＋全量完成後世代整合計劃：slice 對帳、指標因果重算、備份、驗收）。
- 對照摘要：符合 #4 Parquet+ZSTD（本機世代）、#10 US$0（2026-12-21 22:40 Billing 驗證：Free 2,000 分鐘用滿、billed US$0、五個 US$0 budgets 阻擋，約 2027-01-01 重置）；其餘部分——日K v2 405,539 列至 2026-12-18（2025 增補 54,489、TPEx 待抓 19,325、12-15 缺、12-21 PARTIAL 未 DAY_VERIFIED）；分鐘 v3 12,078,429 列（2026-03 起）＋Fugle pilot 180,061 列，全量排 17:00；TXF 1m 3,871,099／5m 772,555／1D 6,389 本機全歷史、正式同步未跑；5m 修正段 1,043,788 列待 canonical 合併與上傳；佇列 119,357 零推進為 pace cap 設計、6588 PARTIAL、fdd596d 待正式部署；排程 16:50 查核／17:00 Fugle 全量／18:00 日報／23:40 驗收／2027-01-01 額度 resume 保留。
- 本段尾部追加，歷史不刪減；docs 零 Actions 觸發；未讀金鑰。
- 16:01 修正：不新增 Google Drive 備份路徑（Drive 上傳核准已由用戶拒絕、未執行）；維持 Parquet+ZSTD＋GitHub Private Release；Fugle 授權先釐清（官方無私人備份明文許可、禁止未經同意重製/散佈/傳送第三人），確認前原始資料不上 Release；暫沿用原量化電腦保存，交接包已備（pilot tar.gz sha256 ac44fa29…4781＋README＋SHA256SUMS，暴富不連接不遠端）；授權詢問稿已備待用戶確認寄出；17:00 全量排程保留。

## 管線接線查核與修正（2026-12-22 16:07 Asia/Taipei，用戶指示）
- 原管線地圖：Fugle 每日源已接 canonical 至 2026-12-21；Writer/CAS 佇列 119,357 零推進為 pace cap 設計、pace v2 30/30 未部署、fdd596d 待正式部署、Actions 額度至約 2027-01-01；分鐘 v3 12,078,429 列、日K v2 405,539、TXF 1m 3,871,099 本機世代鎖定；5m 修正段 1,043,788 待 canonical 合併；Private Release 部分已上傳 digest 相符；唯讀三方驗收未完成。查核檔 pipeline-wiring-audit-20261222.md。
- 年切片偏離根因：平行本機旁路，未接 Writer/CAS（佇列 cap-bound 承載不了 2,044 請求）、canonical、指標欄、備份、唯讀；原自動流程未被修改，阻塞是繞道原因非結果。
- 接線修正：wire_pipeline.py+wire_indicators.mjs 沿用既有版式/引擎——raw→1m 月分區 Parquet+ZSTD→5m 衍生→indicators.js apply5mRows 因果指標→manifest/checkpoint（v3 schema）→備份 tarball+sha256。Pilot 實測 26 segments、220,474 列（1m 180,061/5m 40,413、ema_5 非空 40,413）、tar sha256 064d1093…。17:00 全量排程已更新含接線步驟，slice4 對帳不覆寫。
- 授權：官方明文禁止未經同意重製/散佈/傳送第三人，Private Release 私人備份未見明文授權、保守不可逕行；LICENSE_GATE.json 閘門保留，確認前不上傳不刪功能，詢問稿待寄。不新增 Drive、Windows 非前置、US$0、不觸發 Actions。

- 2026-12-22 16:11 排程與授權釐清：17:00 為一次性 Fugle 全量年切片歷史取得（用戶 11:16 批准），非每日當日回補；原每日流程（股票 finalized~15:36、TXF 16:45 DONE、回補窗 16:45-午夜）不變。排程指令已加啟動閘門：今日 DONE 後才開始、未 DONE 延後、429/403 立停，不搶每日額度。Fugle 條款逐條核對：Developer Docs 使用規範明文禁出售/出租/轉讓/再授權/傳送予第三人，服務條款一（一）禁未經同意重製/散佈/公開傳輸；本人專屬 GitHub Private Release 私人備份未明文授權、亦未明文禁止，不得推定全面禁止。LICENSE_GATE 改標 unconfirmed_not_explicitly_prohibited，備份管線完整保留，上傳一步待書面確認或用戶裁決，主線繼續，部署與授權分開。證據 schedule-license-clarification-20261222.md。
