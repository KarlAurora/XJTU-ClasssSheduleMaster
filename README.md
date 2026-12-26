# 仙交排课大师 · XJTU-ClasssSheduleMaster

面向**西安交通大学（XJTU）**本科生与研究生的**正式选课前模拟选课、培养计划追踪、跨选规划与课表预览工具**。

> **严格只读安全设计**：本项目仅通过本地代理向 `xkfw.xjtu.edu.cn` 发起**只读查询请求**（课程池、已选课表、校区字典、实时容量），**绝不调用选课（`volunteer.do`）或退课（`deleteVolunteer.do`）接口**，可放心用于正式选课前的课表排兵布阵。

---

## 核心功能

### 1. 直连西交选课系统（参考 `Hz162/XJTU-Course-Genius`）
- 完整实现西交 CAS 统一身份认证状态机：
  - CAS RSA 公钥（`PKCS1_v1_5`）密码加密（`__RSA__` 前缀）
  - 稳定设备指纹 `fpVisitorId`
  - 图形验证码复用会话重试（避免刷新 CAS `execution`）
  - MFA 手机短信 / 邮箱验证与 Safety Verify 二次安全认证
  - 本科生 / 研究生多身份选择与 `register.do` Token 获取
- 支持读取选课轮次（`student/{code}.do`）并**允许尝试进入尚未正式开放的预览轮次**，同步全校五大选课池：
  - **主修推荐（`TJKC`）** — `recommendedCourse.do`
  - **方案内跨选（`FANKC`）** — `programCourse.do`
  - **方案外跨选（`FAWKC`）** — `programCourse.do`
  - **基础通识（`XGXK`）** — `publicCourse.do`
  - **体育专项（`TYKC`）** — `programCourse.do`（含专项名称 `sportName`）
- 自动合并系统已预置/已选课程（`courseResult.do`），支持多校区联合同步与教学班容量按需刷新（`capacity.do`）。

### 2. 离线快照 & 仿真演示模式
- **开箱即用演示数据集**：内置涵盖兴庆 / 雁塔 / 创新港三校区、五大选课池、单双周与分段周次、平行教学班和跨选场景的仿真数据，无需校网即可体验全部排课功能。
- **离线课程池快照（JSON）**：连校网拉取一次全校开课后，可导出 JSON 快照本地保存或分享给同专业同学，断网状态下随时继续排课。
- **手动添加自定义课程**：支持补录尚未同步的跨选课、辅修课或实践时间占位。

### 3. 培养计划追踪与跨选规划
- **按「课程 → 平行教学班」归组浏览**：支持关键词检索、五大选课池切换、跨校区筛选、「仅看无冲突」过滤，以及**点击课表空位反查该时段可选课**。
- **培养计划面板**：自动归纳本学期必排主修与方案内选修清单，实时统计**计划内学分 / 方案外跨选学分 / 基础通识学分**占比与上限预警。
- **同门课一键换班 & 悬停幽灵预览**：鼠标悬停在任意候选教学班上，右侧课表立即以虚线脉冲块预览占位并高亮精确冲突节次。

### 4. 高精度交互式周课表与智能排课
- **精确到周次的冲突检测**：解析单双周（`1-15周(单)` / `2-16周(双)`）与分段周次（`1-8周` / `9-16周`）；同节次但周次错峰的课程并排显示并标注「错峰」，真正重叠的节次标红并给出精确重叠周次。
- **同日跨校区紧邻提醒**：自动检测同一天紧邻节次跨兴庆 / 雁塔 / 创新港校区的赶课风险。
- **西交冬春 / 夏秋双作息切换** + **全学期总览 / 第 1–20 周单周精确视图**。
- **多方案对比**：自由新建、复制、重命名多套排课方案（`localStorage` 自动保存）。
- **智能无冲突排课求解器**：基于 MRV 启发式 + 位掩码剪枝的回溯算法，按偏好（避早八、避晚课、减跨校区、集中上课天数、避满班）自动生成 Top K 最优零冲突组合，无解时精准诊断冲突课程对。

### 5. 衔接正式选课的多格式导出
- **高清课表 PNG 图片**（2x Retina Canvas 渲染）
- **标准日历 `.ics` 文件**（支持设置开学第一周周一日期与冬春/夏秋作息，兼容 Apple / Google 日历与 WakeUp 课程表）
- **`XJTU-Course-Genius` 兼容抢课配置 `config.json`**（自动导出选定教学班、志愿序号及需退选的冲突预置课 `delcourses`）

---

## 快速开始

### 环境要求
- Node.js `>= 20`（推荐 22+）
- pnpm `>= 9`

### 一键启动 WebUI（推荐）

- **Windows**：直接双击根目录的 [`start.bat`](start.bat) 即可自动检测依赖、按需构建、启动本地只读服务并自动打开浏览器。
  - 可选参数：
    - `start.bat -Dev`：开发热重载模式（前端 `http://localhost:5173` + 代理 `127.0.0.1:18721`）
    - `start.bat -Rebuild`：强制重新构建后启动
    - `start.bat -Port 18888`：自定义监听端口（默认 `18721`，被占用时自动顺延）
    - `start.bat -NoBrowser`：仅启动服务不自动打开浏览器
- **macOS / Linux**：运行 `./start.sh`（支持 `--dev`、`--rebuild`、`--port <N>`、`--no-browser`）。

### 手动安装与运行

```bash
# 安装依赖
pnpm install

# 同时启动本地只读 API 代理服务端 (127.0.0.1:18721) 与 Vite 前端 (localhost:5173)
pnpm dev
```

打开浏览器访问 `http://localhost:5173` 即可使用。

### 生产构建与单进程运行

```bash
# 构建前端静态资源与后端 TypeScript
pnpm build

# 启动单进程服务（默认监听 http://127.0.0.1:18721，可通过 PORT 环境变量修改）
pnpm start
```

### 运行类型检查与自动化测试

```bash
pnpm typecheck
pnpm test
```

---

## 项目结构

```text
XJTU-ClasssSheduleMaster/
├── shared/                    # 前后端共享领域引擎与类型
│   ├── types.ts               # 核心数据结构、五大课程池元数据、西交冬春/夏秋作息表
│   ├── scheduleParser.ts      # XJTU 时间地点字符串 & teachingTimeList 解析器、周次位掩码
│   ├── conflictEngine.ts      # 周次级精确冲突检测、跨校区紧邻预警、学分统计
│   ├── autoScheduler.ts       # MRV + 位掩码剪枝的智能无冲突排课求解器
│   ├── exporters.ts           # .ics 日历 / Course-Genius config.json / 快照校验导出
│   └── demoData.ts            # 西交三校区仿真演示数据集
├── server/                    # 本地只读 Express 代理后端 (127.0.0.1:18721)
│   ├── http/cookieJar.ts      # 跨域重定向手动追踪 + 持久化 CookieJar
│   ├── auth/crypto.ts         # CAS RSA PKCS1_v1_5 加密 + SHA-256 设备指纹
│   ├── auth/casClient.ts      # XJTU CAS 完整认证状态机 (验证码/MFA/Safety Verify/本研选择)
│   ├── course/xkfwClient.ts   # xkfw.xjtu.edu.cn 只读查询与响应归一化
│   └── index.ts               # REST API 路由与静态托管入口
├── src/                       # React 19 + TypeScript + Tailwind v4 前端
│   ├── lib/                   # API 客户端、localStorage 持久化、2x Canvas PNG 渲染器
│   ├── components/            # 顶栏、课程目录、培养计划、已排清单、交互课表与弹窗
│   └── App.tsx                # 主工作区状态编排
└── tests/                     # Vitest 单元测试 (解析器、冲突引擎、求解器、CAS 与 xkfw)
```

---

## 致谢

- XJTU CAS 登录流程与 `xkfw.xjtu.edu.cn` (`xsxkapp`) 只读课程查询接口参考了 [Hz162/XJTU-Course-Genius](https://github.com/Hz162/XJTU-Course-Genius)。
