# Inspiration & Engineering Storyboard

一個同時支援 **Obsidian 本地雙向插件（`.storyboard.md`）** 同 **Vite 本機編輯器／Vercel 只讀靜態站** 嘅個人視覺靈感同工程思維無限畫布。

用來收集同消化 X（工程思維、多 Agent 協作、取捨判斷）、Pinterest（設計與審美參考）、GitHub（Skills 與項目）以及 Obsidian 本地 Markdown 筆記。系統保留原始視覺縮圖與原話，避免文字轉譯造成資訊折損，並喺無限點陣畫布上用連線、AI 結構拆解卡同個人判斷便簽建立長期脈絡。

## 核心功能

### 1. Obsidian Excalidraw 式單檔本地插件（`FileView`）與雙向 Vault 連結
- **一檔一畫布（1 `.storyboard.md` = 1 Canvas）**：`StoryboardView` 繼承 Obsidian 原生 `FileView`。喺 Vault 任何資料夾（包括根目錄、`Storyboard/`、`Journal/`、`Projects/`）打開任何 `.storyboard.md` 檔案，都只載入該單一檔案（零全庫掃描），Obsidian 左側檔案總管會原生高亮該檔案、分頁列顯示精準檔名，並且完全隱藏左側多畫板導航，呈現純淨無邊框畫布。要切換到 Markdown，可以喺 Command Palette（⌘P）執行 **Switch between Storyboard View and Markdown View**，或者喺 File Explorer 右鍵撳該檔案，揀 **Open as Markdown**。
- **一鍵開新畫布**：撳左側 Ribbon 圖示即刻喺設定資料夾建立一份獨立時間戳檔案（`Storyboard YYYY-MM-DD HH.mm.ss.storyboard.md`），自動於 File Explorer 定位並直接開新分頁；喺 File Explorer 右鍵任何資料夾可選 **New Storyboard** 即地建立，右鍵 `.storyboard.md` 可選 **Open as Storyboard** 或 **Open as Markdown**。同秒連按會自動串列分配 ` 2.storyboard.md` 避免撞檔，重開已開啟嘅 `.storyboard.md` 會直接聚焦原有分頁而唔會開重複分頁。
- **純本地雙向 Markdown 格式**：每份 `.storyboard.md` 頂部保留 YAML frontmatter（`storyboard-plugin: parsed`）、人類可讀大綱與 `## Linked Files` 雙向 `[[wikilink]]` 區塊，底部附資料塊；Obsidian 圖譜同反向連結可直接識別。所有畫板與圖片均完全存放於本機 Vault，唔依賴任何外部資料庫或帳號登入。
- **拖放本地檔案與實時改名追蹤**：支援從 Obsidian 檔案列表直接拖入本地 `.md`／PDF／圖片，或經工具列快速揀選器關聯筆記到畫布；點擊卡片上嘅 `[[筆記名]]` 會重用已開分頁或喺右側分欄打開。喺 Obsidian 檔案總管改名或移動 `.storyboard.md` 或所屬資料夾時，`StoryboardView`（`onRename`）與 `VaultAdapter`（`setSingleFilePath`）會即時同步路徑、分頁標題、還原佇列與卡面連結，就算處於損壞／衝突只讀復原模式都唔會流失目標檔案。
- **無縫融入與熱重載**：透過 `obsidianLeafChrome.css` 與 CSS scope 隔離將 Obsidian 原生頂欄透明融入暖紙點陣畫布；配合 `pjeby/hot-reload` 與插件目錄內嘅 `.hotreload` 標記，每次執行部署腳本後 Obsidian 會自動熱重載插件。

### 2. Web 版左中懸浮 120fps 手繪橡膠管導航（`WavyHoseNav`）與多專案資料夾
- 喺 Web 編輯器與公開靜態站（`singleFileMode=false`）保留左中懸浮纖幼手繪橡膠管時間線（桌面寬 `176px`、窄屏 `158px`，以縱向高度換取畫布寬度，唔會擋住左上角 Inbox 或筆記卡片）。
- 統一採用 `Shantell Sans` 圓潤手繪無襯線字體，去掉無意義日期小字；專案大標題支援本機即時點擊重命名，站點支援拖曳排序或 `Alt+←`／`Alt+→`（同專案內相鄰換位，就算全域排序夾住其他專案都唔會跳空）。
- 原生瀏覽器 compositor 橫向滑動（`scroll-snap-type: x mandatory` + 被動捲動監聽 + `resolveEagerProjectIndex` 滯後中點切換 + 底部連續變形圓點），支援滑鼠拖曳與點圓點平滑跳轉。
- 每個畫板站點支援右鍵或 `⋯` 呼出選單：**Rename board**、**Open as Markdown**、**Reveal in Vault**、**Move to Project** 同兩步確認 **Move board to Trash**（`⌘Z` 可即時還原返原專案資料夾，原路徑被佔用時自動加編號避開覆寫）。

### 3. 零卡頓切板與 120fps 無限點陣畫布（`StoryboardCanvas` + `boardSwitchCache`）
- 採用 `#EDEAE7` 暖紙點陣背景、獨立 GPU 合成層與單幀 rAF 鏡頭管道（平移 `H`／長按 `Space`、縮放 `+`/`-`/`⌘0`、無小地圖）。
- 引入 `src/core/boardSwitchCache.ts`（`HeightCache`、`ViewportCache`、`shouldCommitHeightPatch`、`createFrameCoalescer`），並按 `board.id` 與節點版面簽名（寬度／內容長度）嚴格隔離與失效檢查：
  - 返回已瀏覽過嘅畫板時即時復原手動鏡頭與量度高度，消除冷啟動跳鏡與重算抖動；
  - 離開期間如果有卡片改闊、移動或筆跡移動，未手動移動鏡頭嘅畫板會自動重新取景；
  - 刪除最後一張便簽或 Trash 後新建同 slug 畫板時自動清走舊快取，絕唔會跨板洩漏高度或縮放倍率。
- **拖曳疊放母→子自動連線（`reparenting.ts` + `edgeRouting.ts`）**：拖任何卡片疊到母卡上方放手即自動建立 `母→子` 深藍曲線與共幹分支（shared-trunk fan-out），末端使用 Park-Miller 確定性手繪雙翼鋼筆箭嘴。
- **Excalidraw 式連線與箭嘴彎曲／行內文字**：點選任何連線或手繪箭嘴後，可拖曳中點手柄自由調整弧度，按 `Enter` 或雙擊直接喺線身中央打字加標籤。

### 4. 個人版 Excalidraw 手繪層、橡皮擦與精簡開卡體驗
- 確定性 RoughJS 式不完美手繪引擎（`sketchGeometry.ts`）：自由手繪筆（`P`）、橢圓／圓圈（`O`）、雙筆方框（`R`）、開翼箭嘴（`L`），配 4 色墨水與實時線段碰撞橡皮擦（`E`，附漸隱軌跡與 `Alt` 撤回擦除預覽）。
- 底部浮動工具欄固定正中（`width: max-content`），開關 Inbox 或右鍵選單均維持零位移。
- **精簡開卡與直覺取捨（`EvidenceDrawer` + `VerdictPlunger`）**：
  - 去掉舊版厚重底部按鈕列與三檔滑桿，改用黃銅機械 **VerdictPlunger** 統一操作：輕點切換 **Highlight（金色重點）**／**普通模式**，長按切換 **Reject（經典手繪大紅叉）**。
  - 從右往左物理弧度撕紙手勢（無多餘提示小字）直接將卡片撕離畫布並退回 Inbox。
  - 支援逐字螢光筆摘錄原話到奶油黃拍紙簿與 5 粒 Rubber Hose 跳舞小星星評分（`<hose-rating>`），以及全系列卡面／筆記／燈箱 75% 至 180% 縮放（`⌘+`/`⌘-`/`⌘0`）。
- **單鍵 `N` 新增個人便簽與 Excalidraw 快捷鍵角標**：直接按 `N` 新增個人便簽（保留 `⌘N` 畀 Obsidian 原生開新筆記），工具列 12 粒單鍵工具右下角帶柔和快捷鍵提示，每次新增便簽都會經非重複洗牌班底（`characterCast.ts`）喺左下角輪換彈出唔同嘅 1930 年代手繪動畫角色。
- **Manila Folder 私人 Inbox（`InboxPanel`）**：按 `I` 或工具列開啟即自動聚焦輸入框，連續 `Drop` 網址後保持聚焦；支援從卡片或 `Pin` 直接拖放到畫布指定位置，刪除 Inbox 項目設有防誤觸確認步驟。

### 5. 完整決策記錄畫板（`Build Log & Decisions`）
- 內置 `content/boards/making-of-storyboard.json`（及 Vault 內嘅 `Build Log & Decisions.storyboard.md`），完整收錄由第 1 輪至第 23 輪共 **43 張視覺節點、10 張 AI 結構讀解卡、10 張個人判斷便簽與 66 條演化連線**，涵蓋所有保留方案、被否決原型（附紅叉標記）、審美重構與多 Agent 實測踩坑紀錄。

## 快速啟動

需求：Node.js 22.18+（執行 `seed:x` 需要 Node 原生 TypeScript 匯入支援）。

```bash
npm install
npm run seed:x   # 擷取首批真實 X 帖、本地快取圖片並建立初始畫布
npm run dev      # 啟動本機編輯器（預設 http://127.0.0.1:5174）
```

## 常用指令

| 指令 | 用途 |
|---|---|
| `npm run dev` | 啟動本機 Storyboard 編輯器（啟用 `/__local/*` API 同 Inbox） |
| `npm run typecheck` | 執行 `tsc --noEmit` 嚴格型別檢查 |
| `npm test` | 執行全套 Vitest 單元、整合、屬性與盲點回歸測試（37 檔案，1,626 條測試） |
| `npm test -- tests/single-file-excalidraw-mode.test.ts` | 驗證 Excalidraw 單檔命名、零全庫掃描載入、檔案／資料夾改名與損壞復原 |
| `npm test -- tests/obsidianPlugin-blindspots.test.ts` | 驗證 `FileView` 生命週期、Ribbon 防並發建檔、右鍵選單、釘選分頁與多面板隔離 |
| `npm test -- tests/round23-blindspots.test.ts` | 驗證切板高度／鏡頭快取隔離、捲動同步、專案換位與 Vault 改名還原 |
| `npm test -- tests/boardSwitchCache.test.ts` | 驗證 `HeightCache`、`ViewportCache`、`shouldCommitHeightPatch` 與 rAF 合併器 |
| `npm run build` | 執行 `tsc --noEmit` 同 Vite 靜態建置，產出只含已發佈內容嘅 `dist/` |
| `npm run build:obsidian` | 打包離線 Obsidian 插件至 `dist-obsidian/`（自動執行 CSS 作用域封裝） |
| `npm run build:all` | 一次過檢查型別並建置 Web 靜態站與 Obsidian 插件 |
| `node scripts/install-obsidian-vault.mjs "<Vault 路徑>"` | 安全安裝或更新 Obsidian 插件至指定 Vault（絕唔覆蓋已有 `.storyboard.md` 同 `data.json`） |
| `node scripts/prove-it-ui.mjs` | 用真實 Chrome 檢查 `1440`／`1024`／`820` 視窗文字邊界、Inbox 零重疊、右鍵選單與切板耗時並輸出 `proof/round23/` 截圖 |
| `npm run verify` | 執行 `scripts/verify-prove-it.mjs` 全流程真實 Chrome 互動驗證 |
| `npm run preview` | 預覽 `dist/` 靜態公開站（`http://127.0.0.1:4173`） |

## 目錄結構

```text
├── content/                         # 本機可讀寫資料
│   ├── site.json                    # 工作區標題與畫板預設次序
│   ├── inbox.json                   # 私人收件箱（公開建置時自動剔除）
│   ├── boards/
│   │   ├── agent-spec-debate.json   # 主題範例畫布（Spec First vs. Iterate Live）
│   │   ├── making-of-storyboard.json # 本專案 23 輪完整決策記錄與被否決原型畫布（43 節點）
│   │   └── visual-taste-draft.json  # 私人草稿範例（published: false，唔會打包入 dist）
│   └── assets/                      # 本機快取頭像、帖文圖片、決策截圖與貼上截圖
├── docs/
│   └── decisions-inspiration-storyboard.md  # 初始需求訪談決策記錄
├── proof/                           # prove-it 真實 Chrome 多尺寸驗證截圖
├── public/
│   └── rubber-hose-ui/              # MIT 授權獨立動畫元件（9 款元件 + LICENSE）
├── scripts/
│   ├── build-obsidian-plugin.mjs    # esbuild 離線打包 Obsidian 插件（main.js / styles.css / manifest.json）
│   ├── scope-obsidian-css.mjs       # 將樣式安全封裝至 .sb-obsidian-root 避免影響 Obsidian 介面
│   ├── install-obsidian-vault.mjs   # 安全部署插件與初始化示範畫板至本機 Vault
│   ├── prove-it-ui.mjs              # 多尺寸真實 Chrome 文字量測、切板耗時與截圖驗證
│   ├── verify-prove-it.mjs          # 端對端 Chrome 互動與 Rubber Hose 驗證
│   ├── bombadil-fuzz.mjs            # Bombadil 式隨機 UI 性質亂點測試
│   └── seed-real-x.mjs              # 真實 X 種子資料擷取腳本
├── src/
│   ├── obsidian/
│   │   ├── main.ts                  # Obsidian 插件入口、Ribbon 建檔、資料夾右鍵選單、分頁重用與設定頁
│   │   ├── StoryboardView.tsx       # Obsidian 原生 FileView 單檔畫布容器、改名同步與只讀復原介面
│   │   ├── vaultAdapter.ts          # `.storyboard.md` 單檔零掃描／多檔讀寫、三方合併與改名追蹤
│   │   ├── vaultDrop.ts             # 解析從 Obsidian File Explorer 拖入畫布嘅本地檔案與 URI
│   │   ├── obsidianFetchers.ts      # 經 Obsidian `requestUrl` 離線擷取 X / GitHub / Pinterest 與圖片
│   │   ├── obsidianLeafChrome.css   # 無縫融入 Obsidian 頂欄與暗色模式隔離樣式
│   │   └── manifest.json            # Obsidian 插件清單
│   ├── core/
│   │   ├── types.ts                 # 核心資料型別、連線弧度、手繪筆跡、VaultLink 與文件驗證
│   │   ├── store.ts                 # 不可變畫布操作、連線、筆記、手繪筆跡、Inbox 轉移與搜尋
│   │   ├── boardSwitchCache.ts      # 切板高度快取、鏡頭快取、高度補丁判斷、滯後切頁與 rAF 合併器
│   │   ├── projects.ts              # 多專案資料夾路徑解析、命名驗證與安全 Vault 路徑檢查
│   │   ├── storyboardMarkdown.ts    # `.storyboard.md` 雙向解析、序列化與 `## Linked Files` 生成
│   │   ├── boardOrder.ts            # 畫板自訂排序、不可變重排與公開快照次序過濾
│   │   ├── undoHistory.ts           # 跨動作與跨畫板刪除還原堆疊及併發編輯位置協調
│   │   ├── edgeRouting.ts           # 共幹分支（shared-trunk fan-out）、自訂彎曲弧度與手繪雙翼箭嘴
│   │   ├── reparenting.ts           # 拖曳疊放母→子命中偵測、防循環檢查與避障平衡排位
│   │   ├── sketchGeometry.ts        # RoughJS 風格手繪幾何（圓／框／箭嘴）、行內標籤與橡皮擦碰撞
│   │   ├── inboxDrag.ts             # Inbox 拖曳門檻、放手座標換算與連續 Pin 錯位
│   │   ├── indexDeck.ts             # 開卡疊層狀態機與鍵盤切卡解析
│   │   ├── tactileEngine.ts         # 阻尼彈簧、3D 傾斜、物理撕紙與墨水粒子運算
│   │   ├── risoPaper.ts             # 星級評分、確定性手撕紙邊與分層接觸光影
│   │   ├── characterCast.ts         # 8 位 Rubber Hose 卡通角色非重複洗牌班底
│   │   ├── rubberHoseBridge.ts      # SSR 安全 Web Component 載入器
│   │   ├── workspaceOverlay.ts      # 嚴格互斥浮層狀態機與鍵盤快捷鍵解析（含單鍵 N）
│   │   ├── noteInspector.ts         # 縮放範圍、百分比同來源卡查找
│   │   ├── sourceUrlParsers.ts      # X / GitHub / Pinterest / 通用網址解析
│   │   └── publishFilter.ts         # 公開快照白名單過濾（自動剔除草稿、Inbox 與本地 vaultLink）
│   ├── server/
│   │   ├── fetchers.ts              # 本機 Web 版網址擷取與圖片驗證
│   │   └── localApiPlugin.ts        # Vite 本機檔案 API（/__local/*）與靜態發佈 hook
│   ├── api/
│   │   ├── client.ts                # 本機／公開工作區客戶端
│   │   └── storageAdapter.ts        # Web 與 Obsidian 共享儲存介面定義
│   ├── components/
│   │   ├── WavyHoseNav.tsx          # 左中纖幼 120fps 手繪橡膠管專案與畫板導航＋右鍵選單
│   │   ├── StoryboardCanvas.tsx     # 120fps 點陣畫布、切板快取、母子掛接、手繪層與箭嘴標籤編輯
│   │   ├── SourceCard.tsx           # X / GitHub / Pinterest / 截圖／本地 Vault 筆記卡、物理撕紙與取捨框
│   │   ├── VerdictPlunger.tsx       # 黃銅機械取捨按鈕（點按 Highlight／普通，長按紅叉 Reject）
│   │   ├── NoteCard.tsx             # 淺藍紫 AI 結構讀解卡與粉紅個人判斷便簽
│   │   ├── NoteInspector.tsx        # 筆記放大閱讀、編輯、跳轉來源與定位畫布
│   │   ├── InspectorControls.tsx    # 共用縮放控制與快捷鍵
│   │   ├── EvidenceDrawer.tsx       # 開卡閱讀、螢光筆摘錄、奶油黃拍紙簿與小星星合唱團
│   │   ├── InboxPanel.tsx           # Manila Folder 私人 Inbox（自動聚焦、拖放 Pin、防誤刪確認）
│   │   ├── RubberHoseStage.tsx      # 左下角 8 位 Rubber Hose 輪換卡通反應舞台
│   │   ├── MobileStream.tsx         # 手機端（`< 768px`）視覺卡片流與即時篩選
│   │   └── workspaceEvents.ts       # 多分頁事件歸屬（`isEventOwnedByShell`）與輸入欄判斷
│   ├── App.tsx                      # 工作區狀態機、多專案協調、撤回堆疊與序列化防抖儲存
│   └── styles/app.css               # 點陣工作枱、纖幼橡膠管導航、暖色紙張光影與開卡樣式
├── tests/                           # 37 個 Vitest 測試檔（共 1,626 條單元／整合／屬性／盲點測試）
├── AGENTS.md                        # 自動化守護規則與驗證對應表
├── DESIGN.md                        # 去 AI 味審美準則與用戶已確認設計決策
├── PLAN.md                          # 專案架構計劃
└── vercel.json                      # Vercel 靜態部署設定
```

## 配合本機 Coding Agent 生成 AI 拆解卡

系統唔綁定任何付費 LLM API Key。你可以喺 Obsidian 或 `npm run dev` 隨手貼網址、截圖或本地筆記入畫布，然後直接叫你常用嘅本機 Agent 讀取對應嘅 `.storyboard.md`（或 `content/boards/<slug>.json`），按 `src/core/types.ts` 嘅 `AIBreakdown` 結構補寫 `aiNotes` 與 `connections`，儲存後即可見到淺藍紫結構拆解卡。

## 部署到 Vercel（公開靜態站）

1. 喺本機將需要公開嘅畫布設為公開（或喺對應 JSON 設 `"published": true`）。
2. 執行 `npm run build`，確認 `dist/public-data.json` 只包含已發佈畫布，且自動剔除 `inbox.json`、本地 `vaultLink` 卡片與未引用圖片。
3. 推送到 Git 倉庫並連接 Vercel（已附 `vercel.json`，自動建置並發佈 `dist/`）。
