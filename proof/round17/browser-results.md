# Round 17 畫布驗證紀錄

## 測試環境

用 Dia 離線載入新建嘅 `dist-obsidian/main.js` 同 `styles.css`，配合本機 Obsidian 嘅 `app.css`、模擬嘅工作區 DOM 同插件 API，以及從暫存 Vault 讀取嘅看板資料。暫存 Vault 有 2 個看板同 39 個素材，插件 JS 同 CSS 與最終建置逐個檔案比對一致。測試冇改動使用者嘅 Vault。

以下數字以 CSS px 計，由畫布頂邊起量度。瀏覽器測試用重設縮放掣，快捷鍵 ⌘0 由 Round 17 嘅自動測試覆蓋。

| 工作區 | 開板時首張卡頂邊 | 重設後首張卡頂邊 | 頂部工具列可見範圍 | 工具列左右留白各 | 縮放掣同狀態列間距 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1440 × 900，淺色 | 80 | 80 | 9–41 | 354 | 5 |
| 1000 × 760，深色 | 80 | 80 | 9–41 | 134 | 5 |

兩個尺寸嘅首張卡均為《A Field Guide to Fable》，頂邊同工具列底邊相距 39px。喺 1000 × 760 定位 AI 筆記後，卡片中心喺 y = 372.4px，預期可用範圍嘅中心為 372px。

## 原生控制項同浮層

- 兩種主題嘅原生圖示顏色都係 `rgba(37, 29, 22, 0.58)`。畫紙背景為 `#EFECE6`，套用電影模式類別後為 `#EFE8D5`。原生標題隱藏。旁邊嘅 Markdown 同 Excalidraw 測試分頁保留 40px 高、相對定位、不透明嘅原生標題列。
- 用 `elementFromPoint` 檢查上一頁、下一頁同更多選單。平時 3 個都可以點擊。逐一打開 New Board、InboxPanel、NoteInspector、EvidenceDrawer 同 ImageLightbox 之後，3 個都無法點擊。按 Esc 關閉 ImageLightbox 後，EvidenceDrawer 仍然開住，原生控制項繼續隱藏。關閉 EvidenceDrawer 後全部恢復。
- New Board 彈窗頂邊喺 52px。1440、1000 同 390px 闊嘅桌面分頁，彈窗左右各留 530、310 同 16px。390px 闊嘅分頁冇橫向溢出。
- 800 × 760、520 × 760 同 390 × 760 嘅桌面分頁，縮放掣移至距底 74px，同底部工具列相隔 16px。原生控制項仍可點擊。390 × 844 手機版標題離頂 52px，冇橫向溢出。

## 文字同其他版本

沿用 `scripts/verify-prove-it.mjs` 嘅 `measureVisibleText`，先測出 3 個刻意加入嘅排版錯誤，再移除錯誤重測。以下檢查冇發現文字越界或重疊。

| 離線畫面 | 檢查文字數目 | 問題數目 |
| --- | ---: | ---: |
| Obsidian 桌面版 | 13 | 0 |
| Obsidian 證據抽屜 | 15 | 0 |
| Obsidian 手機版 | 44 | 0 |
| 本機編輯版 | 13 | 0 |
| 公開版桌面 | 15 | 0 |
| 公開版手機 | 44 | 0 |

本機編輯版同公開版以離線資料載入。兩者喺 1440 × 900 開板同重設後，首張卡頂邊都喺 80px。公開版手機畫面有 36 張卡。Obsidian 測試期間冇錄得 JavaScript 錯誤。

## 驗證範圍

沙盒禁止額外嘅 `npm run verify` 綁定 `127.0.0.1:5178`。啟動 Obsidian 同相關瀏覽器測試嘅自動審批失敗，原因為 `approval request failed`。以上係瀏覽器離線量度結果，實際 Obsidian 桌面程式內嘅顯示仍未驗證。截圖已喺瀏覽器檢視，呢份紀錄只保存量度數據。

四項指定指令嘅輸出見 [verification.txt](verification.txt)，建置後樣式同公開資料檢查見 [bundle-checks.txt](bundle-checks.txt)。
