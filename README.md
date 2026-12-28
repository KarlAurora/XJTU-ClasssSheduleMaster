# 仙交排课大师 · XJTU-ClasssSheduleMaster

面向**西安交通大学（XJTU）**本科生与研究生的**正式选课前模拟选课、培养计划追踪、跨选规划与课表预览工具**。

> **严格只读与纵深安全设计**：本项目仅监听本地回环 `127.0.0.1`，内置 Host/Origin/CSRF 校验与 `https://*.xjtu.edu.cn` 出站白名单，**底层 HTTP 客户端硬拦截 `volunteer.do` / `deleteVolunteer.do` 等一切写入接口**；登录密码仅在认证瞬间经 CAS RSA 公钥加密传输、完成后立即从内存清零且不落盘，可放心用于正式选课前的课表排兵布阵。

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
- **直连本科教务系统全校开课查询（`jwxt.xjtu.edu.cn`）提前规划跨选**：复用 CAS 统一认证自动单点登录，无需等待选课系统第二轮开放 `FAWKC`，即可提前按学期、开课学院、课程名、校区、星期节次及通识核心/选修类别检索全校所有学院开课，实时检冲突并一键导入跨选池或排入课表；同时也支持**合并其他专业同学的离线快照为跨选候选**。

### 2. 课程性质精细区分 & 离线快照 / 演示模式
- **精细区分专业必修 / 专业选修 & 通识核心 / 通识选修**：综合解析选课系统多字段性质/类别、`dictionary.do` 字典表与教务全校课表 `XGXKLBDM`（`07` 通识核心 / `06` 通识选修 / `08` 钱学森特色），支持按课程性质一键筛选、培养计划六维学分统计，以及在课程详情中**手动校正细分性质**。
- **开箱即用演示数据集**：内置涵盖兴庆 / 雁塔 / 创新港三校区、五大选课池、专业必修/选修、通识核心/选修与模拟全校跨选开课的仿真数据，无需校网即可体验全部排课功能。
- **离线课程池快照（JSON）与隐私脱敏**：支持一键**脱敏导出**（默认隐藏学号与个人已选）分享给同学，或把其他专业同学的快照「合并为跨选候选」。
- **手动添加自定义课程**：支持补录尚未同步的跨选课、辅修课或实践时间占位，并可指定课程性质。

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
- **WakeUp 课程表双格式导出**：
  - **`.wakeup_schedule`（Android 端完整导入）**：5 行标准 JSON 备份格式，自动写入西交冬春/夏秋 11 节作息时间表、开学第 1 周周一日期、学分、备注与课程配色
  - **`.csv`（iOS / Android 全平台通用）**：严格遵循 WakeUp 官方 7 列标准表格模板（UTF-8 with BOM 防乱码、单双周与中文顿号间断周规范），可直接在 App 内「从 Excel / CSV 导入」
- **标准日历 `.ics` 文件**（支持设置开学第一周周一日期与冬春/夏秋作息，兼容 Apple / Google / Outlook / 飞书等系统日历）

---

## 快速开始

### 方式一：免环境一键傻瓜包（强烈推荐 · 无需安装任何环境）

无需安装 Node.js、pnpm 或任何依赖，直接前往 [**GitHub Releases**](https://github.com/KarlAurora/XJTU-ClasssSheduleMaster/releases/latest) 下载对应系统的便携包即可开箱使用：

| 系统 | 下载文件 | 启动方式 |
| :--- | :--- | :--- |
| **Windows (64位)** | `XJTU-ClasssSheduleMaster-v*-win-x64.zip` | 右键「**全部解压缩**」→ 双击 `双击启动-仙交排课大师.bat` |
| **macOS (M 系列芯片)** | `XJTU-ClasssSheduleMaster-v*-mac-arm64.tar.gz` | 双击解压 → 双击 `双击启动-仙交排课大师.command`（或终端 `./start.sh`） |
| **macOS (Intel 芯片)** | `XJTU-ClasssSheduleMaster-v*-mac-x64.tar.gz` | 双击解压 → 双击 `双击启动-仙交排课大师.command`（或终端 `./start.sh`） |
| **Linux (x64)** | `XJTU-ClasssSheduleMaster-v*-linux-x64.tar.gz` | 解压后运行 `./start.sh` |

> - Windows 请先**全部解压**后再双击，不要直接在压缩包预览窗口内双击。
> - 启动后会自动检查 GitHub Release 新版本（通过 SHA-256 校验后自动替换并重启，离线/超时自动跳过，也可加 `--no-update` 跳过），随后打开默认浏览器访问 `http://127.0.0.1:18721`；使用期间请保持命令行窗口开启（可最小化），用完关闭窗口即可退出。

---

### 方式二：从源码运行（开发者 / 二次开发）

#### 环境要求
- Node.js `>= 20`（推荐 22+；内置 `npm` 即可直接运行，无需单独安装 `pnpm`，也完全兼容 `pnpm`）

#### 一键启动 WebUI

- **Windows**：直接双击根目录的 [`start.bat`](start.bat) 即可自动检测依赖、按需构建、启动本地只读服务并自动打开浏览器。
  - 可选参数：
    - `start.bat -Dev`：开发热重载模式（前端 `http://127.0.0.1:18720` + 代理 `127.0.0.1:18721`）
    - `start.bat -Rebuild`：强制重新构建后启动
    - `start.bat -Port 18888`：自定义监听端口（默认 `18721`，被占用时自动顺延）
    - `start.bat -NoBrowser`：仅启动服务不自动打开浏览器
- **macOS / Linux**：运行 `./start.sh`（支持 `--dev`、`--rebuild`、`--port <N>`、`--no-browser`）。

#### 手动安装与运行

```bash
# 安装依赖（pnpm 或 npm 均可）
pnpm install

# 同时启动本地只读 API 代理服务端 (127.0.0.1:18721) 与 Vite 前端 (127.0.0.1:18720)
pnpm dev
```

打开浏览器访问 `http://127.0.0.1:18720` 即可使用。

#### 生产构建与单进程运行

```bash
# 构建前端静态资源与后端 TypeScript
pnpm build

# 启动单进程服务（默认监听 http://127.0.0.1:18721，可通过 PORT 环境变量修改）
pnpm start
```

#### 本地打包免环境便携傻瓜包

```bash
# 为当前系统构建免环境便携包（输出到 release/ 目录）
pnpm run package:portable

# 指定目标平台（支持 win-x64 / mac-arm64 / mac-x64 / linux-x64）
node scripts/build-portable.mjs --target win-x64
```

推送 `v*` 标签（如 `git tag v1.0.0 && git push origin v1.0.0`）时，GitHub Actions 会自动构建并验证全平台免环境便携包并发布到 Releases。

#### 运行类型检查与自动化测试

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
│   ├── exporters.ts           # WakeUp (.wakeup_schedule / .csv) / .ics 日历 / Course-Genius config.json / 快照校验导出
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
