# Round 18 Inbox 驗證紀錄

## 建置同測試

`npm run build:all && npm test` 結束碼為 0。TypeScript、Web 同 Obsidian 插件建置都成功。29 份測試檔案共 1,347 個測試全部通過，Vitest 用咗 6.63 秒。完整輸出見 [verification.txt](verification.txt)。

- [Round 18](../../tests/round18-inbox-ux.test.ts) 新增 32 個測試，涵蓋焦點重試、連續 Drop、輸入法、貼圖、拖放、取消、寫入失敗重試、多分頁焦點、復原同提示文字。
- `obsidianCssScope.test.ts` 20 個測試同 `round17-obsidian-seamless-canvas.test.ts` 18 個測試全部通過。建置出嚟嘅插件樣式冇 `position: fixed`。
- 臨時 Vault 有 2 個看板同 39 個素材。重新安裝後，`main.js`、`styles.css` 同 `manifest.json` 同最終建置逐個檔案比對一致。
- 公開版嘅 `public-data.json` 符合公開快照，含 2 個已發佈看板。Inbox 係空嘅，冇複製 `content/inbox.json`，39 個素材檔名同引用清單完全一致。

## 位置同儲存

放手時先扣除畫布位置同鏡頭平移量，再除以即時縮放比例。新卡沿用儲存層嘅 380px 闊度。高度視乎內容，所以用畫布未量度卡片前預設嘅 220px 計中心。左上角座標最後先四捨五入。直接撳 Pin 沿用畫布提供嘅原點，如果附近已經有卡就向右移 28、向下移 24 個畫布單位。

| 測試 | 縮放 | 放手位置 | 預期左上角 | 實際儲存 |
| --- | ---: | ---: | ---: | ---: |
| Dia 離線 Web 編輯器 | 86% | (832, 357) | (332, 252) | (332, 252) |
| Dia 離線插件，分頁左上角 (96, 50) | 86% | (858, 407) | (291, 252) | (291, 252) |
| Vitest Web 同 VaultAdapter，拖動期間改變分頁位置 | 35% | (831, 553) | (1333, 801) | (1333, 801) |
| Vitest Web 同 VaultAdapter，拖動期間改變分頁位置 | 180% | (831, 553) | (106, 67) | (106, 67) |

瀏覽器測試直接讀取畫布 CSS 變換矩陣推算預期座標。兩個編輯器都先用 Esc 取消，確認 Inbox 保留原卡，再拖到目標位置。完成後各自新增 1 張卡，Inbox 各減 1 張，焦點返回所屬畫布。Web 另用臨時目錄實測 `ContentRepository` 寫入，再開新實例讀回 (310, 190) 同空嘅 Inbox。VaultAdapter 測試讀回 Markdown 同設定，確認原有筆記仍在。

## 畫面量度

喺 Dia 離線檢視實際畫面。Web 連續兩次 Drop 成功後，網址欄都回復空白兼有焦點。Esc 關閉後再開，亦即時聚焦。由 Pin 拖出嚟嘅預覽見到縮圖、來源、標題同放置提示。分頁內嘅預覽中心喺 (750, 337)，Inbox 透明度為 0.14，背景遮罩透明度為 0。

沿用 `scripts/verify-prove-it.mjs` 嘅文字量度，另檢查 Inbox 同預覽嘅標題、標籤、提示、輸入欄同按鈕。校準時識別到全部 3 個刻意加入嘅排版問題。預覽卡標籤同標題間距調整到 6px 後，以下畫面都冇偵測到文字越界、重疊或 JavaScript 錯誤。

| 畫面 | 文字及控制項數目 | 問題 |
| --- | ---: | ---: |
| Web 1050 × 740，連續收錄後 | 23 | 0 |
| 插件 980 × 710，拖曳預覽 | 22 | 0 |
| 公開版 1440 × 900 | 15 | 0 |
| 公開版 390 × 844 | 44 | 0 |

## 驗證範圍

命令列啟動 Chrome 同獨立 Obsidian 嘅自動審批回報 `approval request failed`。Dia 測試頁用本機插件建置、Obsidian 樣式、模擬嘅工作區同 Vault API。Web 編輯器用模擬 HTTP 回應，公開版載入最新 `dist/`。拖放由測試頁向控制項發出 DOM 指標事件。原生滑鼠拖曳工具回報 `noWindowsAvailable`。未驗證原生 Obsidian、系統輸入法及剪貼簿、第三方網站實時擷取或 Playwright 截圖。冇改動使用者嘅 Vault。

`verify-storyboard` 要求同步更新功能索引。唯讀 `.agents` 嘅寫入審批同樣失敗，已將通過 `git apply --check` 嘅改動保留喺 [feature-map.patch](feature-map.patch)。
