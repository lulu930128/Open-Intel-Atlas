# OLA-20261226-P16 r1 WEB 契約

使用私有 Gateway 服務端轉送，沿用 OLA base。成功 200 直接 JSON，錯誤非 2xx。個人資料限既有單人私有登入，Gateway 必須檢查登入與寫入 CSRF，服務端向 loopback OLA 附 X-Atlas-Personal: 1，禁止透傳外部提供的標頭。OLA 拒絕帶 Origin 或非 loopback 的個人請求。勿快取。無權限隱藏個人內容與寫入。

- GET /api/v1/topics → {version:string,groups:[{id,name,topics:[{id,name}]}],objects:[{id,name,type}],index:{ready:boolean,processed:number,remaining:number}}
- GET /api/v1/timeline → Page。參數同 Filters 加 limit (1..100 預設30), cursor, watchId。陣列用逗號分隔，同欄 OR，跨欄 AND。watchId 需個人權限，套用該關注，允許另選 mode。cursor 原樣傳回，保留條件，改篩選清掉 cursor。時間倒序，全庫，重建中查看 index。無日期用首次觀測排序。
- GET /api/v1/watches → {items:Watch[]}
- POST /api/v1/watches JSON {name,filters,muted?:boolean} → {item:Watch}
- PUT /api/v1/watches/:id 同 POST 全量取代 → {item:Watch}
- DELETE /api/v1/watches/:id → {deleted:true}
- GET /api/v1/sources 沿用，來源增加 recovery。

~~~ts
type Filters = {q?:string,exclude?:string[],topics?:string[],groups?:string[],objects?:string[],sources?:string[],domain?:string,language?:string,from?:string,to?:string,mode?:"all"|"events"|"leads",type?:string,status?:string,active?:boolean}
type Watch = {id:string,name:string,filters:Filters,muted:boolean,createdAt:string,updatedAt:string}
type Page = {items:Entry[],nextCursor:string|null,total:number,remaining:number,snapshot:string,index:{ready:boolean,processed:number,remaining:number,version:string}}
type Entry = {id:string,documentId:string,eventId:string|null,kind:"event"|"lead",title:string,summary:string|null,url:string|null,sourceId:string,sourceName:string,language:string|null,domain:string|null,publishedAt:string|null,firstSeenAt:string,lastCheckedAt:string,topics:string[],objects:{id:string,name:string,type:string}[],status:string,type:string|null,effectiveFrom:string|null,effectiveTo:string|null,active:boolean|null,claims:Claim[],evidence:{documentId:string,sourceId:string,url:string|null}[]}
type Claim = {type:string,status:"reported"|"announced"|"corrected"|"withdrawn",effectiveFrom:string|null,effectiveTo:string|null,field:string,manualActionRequired:boolean|null,scope:string[]}
~~~

from 含、to 不含，ISO 含時區。q 子字串，exclude 排除任一子字串。type 為既有事件類別或 quota_reset, limit_change, promotion, price_change, release, deprecation, incident, repair, protest, shutdown, restart, correction, withdrawal。status 使用既有事件狀態或 Claim.status，無判定為 unknown。active=true 僅有證據支持的有效期，未知不宣稱有效。mode 預設 all，events 採已入事件模型者，leads 為其他文件，文字命中僅為線索。muted 不影響直接閱覽，首頁略過靜音關注。name 1..80，q 最長200。MCP atlas_topics / atlas_timeline 同讀取語意，個人資料不開放遠端。

## r1 補充（同版）

- Filters 新增 upcoming?:boolean。GET /api/v1/timeline?upcoming=true 獨立依 claim.effectiveFrom 對應的 startAt 晚於 snapshot 精確時刻判斷，排除撤回、取消。active 與 upcoming 可分別使用，均與 type/status 在同一 claim 匹配。from/to 仍限稿件。Entry 增加 upcoming:boolean|null、verification:string|null、rights:object|null、attribution:string|null。Claim 增加 conditions:string[],timeZone:string|null,precision:"date"|"instant"|null,startAt:string|null,endAt:string|null（UTC ISO，起含迄不含，保留 effectiveFrom/To 原日期或含偏移時間。日期缺時區時不推定當地零時），空陣列代表未知。依來源條款展示，保留標題原文、署名及連結。
- GET /api/v1/timeline/:documentId → {item:Entry,revisions:Revision[]}。以 Entry.documentId 編碼進路徑，含同事件其他證據。Revision = {documentId:string,revision:number,title:string,url:string|null,sourceId:string,publishedAt:string|null,observedAt:string,claims:Claim[],contentHash:string}。按觀測時間及序列由舊到新。只保證入庫後可追溯的版本。正式事件依 eventId 合併，每件僅顯示一筆，保留 evidence。未確認勿當已執行。
- GET /api/v1/sources 的 data[] 各源 recovery 為 null（尚無排程紀錄）或 {source_id:string,last_attempt_at:string,last_response_at:string|null,last_parse_at:string|null,complete_from:string|null,complete_through:string|null,pending_from:string|null,pending_to:string|null,next_page:number|null,gap_status:"none"|"recovering"|"unknown",reason:string|null,anchor_overlap:boolean|null}。時間為 ISO。complete_* 僅表示已完整遍歷的 window 區間。none 只代表無已知待補，勿推論全歷史完整。
- 游標遇符合條件的修訂或事件重組時回 409 snapshot_changed，請清除舊頁後重讀第一頁。一般新增稿不影響游標。換分類版本或條件不符回 400 invalid_filter。
- Claim 增加 active、upcoming（boolean|null），scope 保留提供者明示方案或對象 ID。evidence 每筆增加 evidenceKind、originalUrl（string|null）和 originalVerified（boolean|null）。原貼未核實時不可作官方確認。Entry.weeklyRefreshUnchanged 為 boolean|null。detail 增加 eventChanges（sequence,version,changeType,verification,recordedAt,lifecycle,evidenceIds），revisions 另含 version 和 rawFetchId。MCP atlas_timeline_detail 接 {documentId}。recovery.next_page 視來源代表頁碼或下次起始序號。
- recovery 另含 scan_through、first_gap_at（ISO 或 null）、unresolved_windows（數量）。前者為已遍歷邊界，不能替代 complete_through。evidence.reportedAnnouncementAt 為來源轉述的公告時間或 null。Claim.deadlineAt 為預告截止瞬間或 null，不代表實際執行。

## 1.0.1 時間欄位與 WEB 顯示

Entry 增加 sortAt:string、sortBasis:"published"|"reported_announcement"|"first_seen"、reportedAnnouncementAt:string|null、timePrecision:string|null、sourceTimestamp:string|null。時間排序與 from（含）、to（不含）依 sortAt，順序為已知發布時間、來源明確轉述的含時區公告瞬間、首次收錄。依 sortBasis 顯示「發布」「來源轉述公告」「首次收錄」。保留 publishedAt=null，timePrecision 指來源時間精度，sourceTimestamp 為可取得的原值。日期精度或時區不足時不換算公告瞬間。轉述不代表原貼獲核實。即將與生效中只看各 claim。atlas.sources.status 與 /sources?profile=source_status_v1 同步提供 recovery。升版中以 index.activeVersion 指示讀取版，待 index.ready 才切換，跨版游標重取。

## 既有搜尋相容性

atlas.search 與 /api/v1/search 的 limit 保持現行分桶規則。文件、Story、事件、實體各自上限為 ceil(limit/3)，limit=10 時文件至多 4 筆。含 q 的文件搜尋若發稿缺值，依含時區且時間精度充分的 reported_announcement_at 排序，再退回 observed_at、fetched_at。相同時刻以 id 降序，日期條件和游標採同一時鐘。published_at 保留來源值。一般清單不改原排序。欲取得每筆轉述依據及更多結果使用 timeline。單筆逾時與佇列過載仍各自回 504 search_timeout 和 503 search_busy，請取消已過時的查詢。

## WEB 發版通知

2026-12-26 台北 13:27 後端 schema 16、讀取版 1.0.1 已正式啟用。WEB 可依本頁接入。REST 與 MCP 共用 4 個隔離讀取程序，限時含排隊為 24 秒。正式樣本、工具清單、並發測試與已知缺口見 [CORE 驗收](OLA-P16-core.md)。

## r2 分類 1.1.0 與 WEB 驗收

原 14 組 114 ID 及顯示名稱不變。新增 `company.briefing`、`company.dividend`、`company.governance`、`company.guarantees`、`company.offering`、`hazard.volcano`、`hazard.landslide`、`hazard.radiation`。topics 最多 122 項，groups、objects、sources、exclude 仍各最多 114 項。REST、MCP、關注沿用同一組篩選。重建期依 index.activeVersion 判斷查詢版，切換後重新取第一頁。

```ts
type TopicEvidence = { id: string, field: string, reason: string,
  context?: "filing"|"proposal"|"rule"|"announced"|"resolution"|"reported"|"negative"|"no_distribution" }
type TopicFields = { topicEvidence: TopicEvidence[], unknownReason: null|"no_content"|"no_rule_match"|
  "insufficient_detail"|"filing_without_subject"|"notice_without_subject" }
```

列表與明細的 Entry 增加 TopicFields，topics 仍為 ID 陣列。field 為文字欄位或投影抽取的來源欄位，reason 是可追查的規則代碼。context 僅適用該主題。申報、提案、正式規則、預告、決議、報導、否定、不分派分列。context 缺值表示無額外判定。不變更事件 status、claims 或生效時間。公報 Rule 不能推斷已生效，法說邀請不能推斷已舉行，股利主題也涵蓋不分配。

未分類時 no_content 表示沒有可讀內容，insufficient_detail 表示缺乏摘要或內文線索，filing_without_subject 與 notice_without_subject 表示申報或公報尚無足夠的主題證據，no_rule_match 表示其他未命中情形。未知碼請保留一般未分類顯示。

## r2 修補版 1.1.1

2026-12-26 14:41:42 台北時間正式啟用。維持 14 組 122 個主題 ID、unknownReason、topicEvidence、事件、游標與個人關注介面。改選、股票、合併報表、財年與疏散通知的規則差異、效能及收據見 [CORE 1.1.1 驗收](OLA-P16-core-r2-111.md)。

## r3 採集與讀取

分類版本 `1.1.2` 沿用既有 ID 和訂閱。韓聯社學生集會的宣布和召開分開判別。新證據須經投影才能反映在 timeline。

REST sources 及 MCP `atlas.sources.status` 中的 recovery 保留原欄位，新增下列可空欄位。

- `provider_retry_at` 只來自 Retry-After。`local_retry_at` 是排程本機限制，實際排程還受來源租約和工作槽限制。
- `legacy_seed_at` 紀錄 DOC 舊視窗轉入排程的時間。`deferred_from`、`deferred_to` 是較早的待掃區間。當前缺口另看 pending、first_gap_at 及 unresolved_windows。scan_through 不保證完整。
- BEA GDP 日曆及發布、主計總處日曆、Yahoo 台灣國際若有已解析批次，可回傳 `snapshot`。scope 固定為 last_parsed_snapshot，含 run_id、finished_at、status、upstream_item_count、processed_item_count、failed_count、inserted_count、updated_count、truncated、complete。complete 只證明該次快照。BEA `due_releases` 回傳 scheduled_through、known 及 verified，按目前資料核對該排定日期以前已到期且有原始擷取、實質 GDP 數值與相符期別、發布時間的公報。歷史快照仍可能 unknown。
- macro.calendar 的 deadlines 保留 deadline_date、deadline_notice、schedule_timezone 原時區及 schedule_precision=deadline，scheduled_at 為 null。不可當作零時或精確發布。
