# OLA-READER-20261227 R4 後端對接契約

沿用 [P16](OLA-P16-contract.md) 私有 Gateway、登入、CSRF、no-store、回應與既有欄位。Gateway 服務端轉送到 loopback，個人請求必附 X-Atlas-Personal: 1，無 Origin，禁止透傳用戶標頭。未換版前不可假定舊服務支援新欄位。

## 讀取

GET /api/v1/timeline?reader=true&limit=30&category=ai&regions=US,EUROPE&includeRelated=true
或 POST /api/v1/timeline（個人唯讀查詢，JSON，最多 2 MiB，適合長收藏／已開啟清單）。成功直接回 Page。GET 陣列逗號分隔，POST 陣列用 JSON。R4 必傳 reader=true，首頁省略其他條件。無隱含日期窗，包含 lead 和 event。明細 GET /api/v1/timeline/:documentId。

- category 省略為綜合，依稿順序 ai、technology、semiconductor、finance、politics、international、society、science、hazards。與地區、其他 P16 filters、watch 分別求交集。
- regions 為 OR，省略或 [] 即全球，含未知。亞洲 ASIA、美國 US、歐洲 EUROPE、台灣 TW、日本 JP、韓國 KR、中國 CN、北美洲 N_AMERICA、南美洲 S_AMERICA、非洲 AFRICA、大洋洲 OCEANIA、中東 MIDDLE_EAST。includeRelated 預設 false。國家可命中上層區域，反向不推定。
- watchId="all" 為所有未暫停關注聯集，或單筆 UUID，R4 暫停者不命中。無啟用回空。savedIds 僅限所列 Entry.id，[] 回空。excludeIds 排除已開啟 Entry.id。三者均個人權限。瀏覽器管理收藏、開啟與續讀，連翻固定同一份 ID 清單，重新查詢才更新。id 用於去重，documentId 用於詳情。
- limit 1..100。下一頁原條件加 cursor=nextCursor，直到 null。切換條件／關注變更清單與游標一併重設，忽略舊請求。400 invalid_filter 或 409 snapshot_changed 捨棄舊游標重讀首頁。403 personal_only 不降級成全站。index.ready=false 標示重建中，避免宣稱完整。

~~~json
{"reader":true,"watchId":"all","regions":["ASIA","US"],"excludeIds":["event1","doc2"],"limit":30}
{"reader":true,"savedIds":["event1","doc2"],"category":"technology"}
~~~

Page = {items:Entry[],total:number,remaining:number,nextCursor:string|null,snapshot:string,index:同 P16}。Entry 追加欄位範例（其餘沿用 P16）：

~~~json
{"id":"doc2","documentId":"doc2","eventId":null,"kind":"lead","categories":["technology","ai"],"directRegions":["JP","ASIA"],"relatedRegions":["US","N_AMERICA"],"publicationDay":"2026-12-20","timePrecision":"day","publishedAt":null,"sortAt":"2026-12-20T00:00:00.000Z","sortBasis":"publication_day"}
~~~

無地區／分類證據回 []。直接優先，僅 relatedRegions 命中時標示間接。publicationDay 為 YYYY-MM-DD 或 null，day 只顯示日期，sortAt 僅為排序鍵。sortBasis 另有 published、reported_announcement、first_seen（觀測）。summary 可為 null，保留來源、連結、權利與署名。

## 關注管理

GET /api/v1/watches → {items:[{id,name,filters,muted,createdAt,updatedAt}]}。POST /api/v1/watches 與 PUT /api/v1/watches/:id（全量保留原有其他 filters）回 {item}，DELETE /api/v1/watches/:id 回 {deleted:true}。muted=true 暫停，false 開啟。filters 只存 P16 條件及 category、regions、includeRelated，不存 reader、watchId、游標或瀏覽紀錄。

~~~json
{"name":"美歐政策","filters":{"category":"politics","regions":["US","EUROPE"],"includeRelated":false},"muted":false}
~~~

## 首頁與總覽共用焦點

唯一來源 GET /api/v1/timeline?reader=true&limit=30（全球綜合、無 cursor），兩處取同一回應的 focus:Entry|null。後端從同一快照近 72 小時、有發稿時間或日期的所有合資格稿件中，依 AI 版本／技術進展、跨類別、時間新到舊、documentId 降冪選一篇。排除額度重置、週期性未更新稿。與 limit 無關。focus.reason 為可直接顯示的繁中推薦理由。沿用 title、summary、sourceName、url、publicationDay、publishedAt、categories、kind。閱讀詳情用 focus.documentId，收藏、已開啟及清單去重用 focus.id。focus 可在本頁 items 之外，仍按原排序出現在後續頁，客戶端顯示大卡時略過同 id，時間序模式保留原位。無稿或其他查詢 focus=null，不以另一套 edition 補位。


## 批次未開啟數（獨立非阻塞讀取）

私有 POST /api/v1/timeline，JSON {"reader":true,"watchId":"all","countsOnly":true,"excludeIds":["event1","doc2"]}。同樣可附全域 category、regions、includeRelated。僅回 {"watchCounts":[{"id":"關注 UUID","total":12,"muted":false}],"snapshot":"ISO 時間","index":{}}。total 為該關注與全域條件交集、排除已開啟且事件去重後的篇數。暫停回 0，依 id 對應，無啟用亦可查。不要帶 cursor 或 savedIds。請獨立非同步取數，失敗或載入中顯示未知，不阻塞主清單。開文後可更新計數，但主清單下一頁沿用起始 excludeIds。重建尚未切換 R4 投影回 503 reader_rebuilding，稍後從第一頁重查。
