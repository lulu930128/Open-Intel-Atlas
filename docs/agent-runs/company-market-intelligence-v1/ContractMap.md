# Contract Map

## 1. Canonical ownership

| Contract | Canonical owner | Consumers / projections | 禁止事項 |
| --- | --- | --- | --- |
| Source policy、run、raw fetch、completeness | OIA Source Registry / Collector / Store | coverage、health、admin diagnostics | UI/MCP 猜測來源完整度 |
| Company／Security reference identity | OIA Entity Foundation | REST、MCP、Stocks UI、OMI identifier mapping | OIA 將 Security 變成 market instrument truth |
| Quote、bar、session、corporate-action market semantics | OMI | OMI UI/AI/consumers | OIA 複製行情或技術分析 |
| Document entity mention | OIA Document Mention Layer | Story links、Event projection | Event/UI/LLM 直接覆寫 canonical Entity |
| Story entity relation/materiality | OIA Story pipeline | Event、capability | 放入 price impact／investment semantics |
| Event entity | OIA derived projection | REST、MCP、UI | 另跑一套 company title matcher |
| Entity outward representation | OIA Capability Layer | REST 與 MCP transports | transports 直接讀 Store 各自重算 |

## 2. Source Result v2 candidate

`createSourceResult({...})` 是新的 canonical object contract；舊 `sourceFetchResult(...)` 保留為 compatibility wrapper，直到既有 adapters 分批遷移完成。

```js
createSourceResult({
  source,
  fetches,
  documents,
  entities,
  relations,
  masterItems,          // upstream item grouped atomic Entity/Relation units
  counts: {
    upstream_item_count,
    processed_item_count,
    intentionally_skipped_count,
    failed_count,
    document_count,
    entity_count,
    relation_count
  },
  completeness: {
    status,              // complete | partial | unknown
    truncated,
    snapshot_complete
  },
  warnings,
  startedAt,
  finishedAt
})
```

### Count invariant

Upstream item 的處理結果是互斥分區：

```text
upstream_item_count
= processed_item_count
+ intentionally_skipped_count
+ failed_count
```

`document_count`、`entity_count`、`relation_count` 是非互斥的 projection cardinality；同一 upstream item 可同時產生 Document、Entity 與 Relation，因此不得將三者相加後與 upstream total 比較。

規則：

- 任一 count 無法證明時使用 `null`／`unknown`，不可填 0。
- `truncated=true`、部分 item failure 或 snapshot completeness 未證實時，run 不得標為完整 success。
- Entity-only source 即使 `document_count=0`，仍以 `processed_item_count` 與 `entity_count` 呈現真實成果。
- HTTP 304 是 `not_modified` outcome，不是假裝處理 0 筆的新完整 snapshot。

## 3. Schema v6 candidate

| Table / change | Purpose | 主要 invariant |
| --- | --- | --- |
| `entity_identifiers` | scoped official identifier、ticker alias、validity、lineage | active `(namespace, authority, scope, normalized_value)` 不得指向多個 Entity |
| `entity_aliases` additive expansion | normalized alias、language、type、method、confidence、validity、source lineage | Document mention 不可更新 canonical name |
| `entity_relations` | Company ↔ Security、issuer、ADR、parent/subsidiary | direction 與 inverse projection 由 contract 固定 |
| `entity_resolution_runs` | resolver version/input scope/counts/warnings | 每批 resolution 可重現、可稽核 |
| `unresolved_entity_mentions` | unresolved／ambiguous queue | unknown 不轉成 0 或自動 Entity |
| `document_entity_mentions` | canonical extraction result | Document + Entity + role + method + run idempotent |
| `story_entity_links` | aggregation、relevance、materiality、evidence IDs | 不保存 OMI market impact |
| `entity_master_snapshots` | source run completeness、counts、content hash、status | 只有 verified complete snapshot 可做 lifecycle diff |
| `entity_master_snapshot_members` | snapshot membership history | partial run 不可作 authoritative absence |
| `source_runs` additive counts | upstream/processed/projection/skipped/failed/truncated/warnings | outward health 與 persisted audit 一致 |
| `sources` coverage descriptor | market/country/capability/guarantee/recoverability | domain health 不等於 entity coverage |

Migration 只建立／擴充 schema。既有 history 的 mention、story link、event projection 與 snapshot membership 由 bounded reprocess 建立。

## 4. Transaction boundary

選用 Store-owned Unit of Work，而不是讓 adapter/resolver/repository 自行 commit：

```text
ingestEntityMasterItem()
  Entity + Identifier + Relation + Snapshot Membership

ingestDocumentVerticalSlice()
  Document + Mention + Story Link + Event Projection
```

- 每個 upstream item 是 bounded atomic unit；不把 1,500／5,000 筆 master 包成單一 transaction。
- Source Run 是 audit aggregator：逐 item 記錄成功／跳過／失敗，最後彙總 counts 與 status。
- public Store methods 可維持 transaction wrapper；Unit of Work 只能呼叫明確的 private/non-owning methods，避免 nested `BEGIN IMMEDIATE`。
- adapter 只產生 contract，resolver 只做 deterministic resolution，pipeline 負責 orchestration，Store 是唯一 commit owner。

## 5. Master snapshot lifecycle

只有同時成立時，才能從「前次存在、本次缺少」產生 inactive candidate：

- provider contract 證明這是完整 snapshot；
- `snapshot_complete=true`；
- `truncated=false`；
- `failed_count=0`；
- source run 終態符合完整成功；
- upstream count 與 membership/count invariants 通過。

inactive candidate 仍不是直接 delete；必須保存 `status`、`valid_from`、`valid_to`、source run 與 snapshot lineage。timeout、429、parser partial、unexpected count drop 或 completeness unknown 一律 fail closed。

## 6. Resolver order

```text
provider structured identity
→ scoped official identifier
→ provider symbol with exchange/market context
→ exact canonical name
→ exact unique alias
→ context-qualified alias
→ unresolved / ambiguous
```

- `MU`、`ON`、`IT`、`AI` 等高碰撞 token 需要 provider symbol、exchange、finance context 或 official identifier 強證據。
- fuzzy／LLM 可以日後提供 candidate review，不得第一版直接寫 canonical Entity。
- canonical name 只有 formal identity source 或 explicit identity policy 可更新。

## 7. Shared capabilities and transports

Candidate capabilities：

- `entityResolve`
- `entityGet`
- `entityDocuments`
- `entityStories`
- `entityEvents`
- `entityRelations`

REST 與 MCP 都只呼叫上述 capability。`/api/v1/entities/resolve` 必須在 generic `/api/v1/entities/:id` 前匹配。

每個 list capability 第一版即包含：

- opaque、filter-scoped、deterministic cursor；
- stable secondary ID ordering；
- bounded page size 與 serialized byte budget；
- coverage、freshness、warnings 與 pagination state；
- compact list／detail 分離，不在列表嵌入完整 evidence/body。

## 8. Entity-specific coverage

Coverage 以 capability slice 回答，不以「finance domain healthy」代替：

```text
company_master        current | stale | missing | partial | failed | disabled | unknown
official_disclosure   ...
general_news          ...
```

每個 slice 至少提供 `latest_success_at`、`last_match_at`、`guarantee`、`recoverability`、warnings 與 relevant source IDs。`best_effort` news discovery 永遠不能因 source healthy 自動宣告 full coverage。

## 9. Release boundaries

- Release A：baseline determinism + frozen contracts。
- Release B：Schema v6 + Store/Source Result + shadow entity pipeline。
- Release C：shared entity capabilities + REST/MCP fixture parity。
- Release D：Taiwan company master／official disclosure + snapshot safety + formal runtime acceptance。
- Release E：Stocks static page + browser acceptance。
- Release F/G/H：SEC、EDINET、OpenDART corporate sources，分開 preflight/acceptance。
- Macro、hazard、patent、general news 是後續獨立 trains，不綁住 Company Intelligence v1 封版。
