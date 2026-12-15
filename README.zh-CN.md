# Meilisearch 管理器

简体中文 · [English](README.md)

一个管理 [Meilisearch](https://www.meilisearch.com/) 的桌面程序：浏览和编辑文档、调试搜索、修改索引设置、跟踪任务、管理 API Key，可以直连，也可以经 SSH 跳板机连接。以前要用 `curl` 调 Meilisearch 接口做的事都可以在界面里完成，其余的可以在请求面板里直接发请求。

连接信息保存在本地配置文件里，没有服务端、没有账号、不用登录：打开程序，选择服务器，就可以开始工作。

![索引的文档列表，右侧打开了一个文档](docs/screenshots/documents-light-zh-CN.png)

<p align="center">
  <img src="docs/screenshots/search-dark-zh-CN.png" width="49%" alt="搜索调试，深色主题">
  <img src="docs/screenshots/settings-light-en.png" width="49%" alt="索引设置">
</p>

## 功能

- **概览**：版本、数据库大小、各索引的文档数、进行中和最近的任务，自动刷新。
- **索引**：创建、改名、修改 primaryKey、交换、压缩、删除。
- **文档**：按过滤条件、排序和字段分页浏览；查看、编辑、复制、删除（单个、多选、按过滤条件或全部）；手工添加 JSON；导入任意大小的 JSON、NDJSON、CSV 文件（分批提交）；导出为 JSON 或 NDJSON。超过 2^53 的数字 ID 和字段顺序都会原样保留。
- **搜索**：关键词、过滤、排序、分面（支持搜索分面取值，点击取值即可加入过滤条件）、匹配策略、使用 embedder 的混合搜索、排序分数、高亮、相似文档，其他参数可以用 JSON 补充，请求也可以复制为 `curl`。
- **设置**：索引的全部设置，可以逐项编辑（列表类每行一个，其余用 JSON），也可以整体按一个 JSON 编辑；保存前显示修改前后的差异；可以单项或全部恢复默认。较新版本新增的设置项会以 JSON 显示。Meilisearch 隐藏后返回的 embedder API Key 不会被误写回去。
- **统计**：索引大小、向量数量和字段分布。
- **任务和批次**：按状态、类型、索引和 ID 筛选；查看详情和错误；按选择或按筛选条件取消、删除。在程序里做的修改会一直跟踪到任务结束，成功或失败都会提示。
- **API Keys**：查看、创建（权限、索引范围、过期时间）、改名、删除；在本地签发 tenant token。
- **运维**：dump、snapshot、导出到另一台 Meilisearch、实验功能开关、webhooks、网络配置、日志级别、Prometheus 指标、压缩任务队列。
- **请求面板**：任意方法和路径，可以从全部 API 接口中选择；请求体支持 JSON、NDJSON、CSV；显示响应的状态、响应头和耗时；保留历史；可以"复制为 curl"（Key 用 `$MEILI_API_KEY` 占位）。
- **SSH 跳板机**：用 SSH agent、私钥文件或密码登录，三选一。第一次连接时显示主机指纹，确认后才连接。
- **只读连接**：适合生产环境。只会发送查询类请求（GET 和搜索），界面、请求面板和后端都会拦截修改操作。
- **可调整布局**：拖动连接栏、导航栏和侧边面板的边缘调整宽度（双击恢复默认），连接栏可以收起。
- **断开连接**：可以手动断开；空闲 30 分钟后也会自动断开，下次操作时自动重连。
- **浅色、深色或跟随系统主题**；**简体中文、繁体中文和英文**。
- 原生程序，支持 **macOS（Intel 和 Apple 芯片）、Windows 和 Linux**，大小约 10–20 MB。

### Meilisearch 版本

在 Meilisearch **1.20 到 1.60 的每个小版本**上测试过（每个小版本的最新补丁版，共 41 个；日常测试使用 1.20、1.57 和 1.60）。连接时会读取服务器版本和实验功能开关，只提供服务器支持的功能；需要更高版本或需要开启实验功能的地方会给出提示。程序还没有专门界面的接口，都可以在请求面板里直接发送。不支持 Meilisearch Cloud 的项目管理 API（Cloud 项目本身的搜索引擎 API 可以正常使用）。

### API 与界面对照

| API | 在程序中的位置 |
|-----|----------------|
| `/health`、`/version`、`/stats` | 顶部信息和"概览" |
| `/indexes`、`/indexes/{uid}`、`/swap-indexes`、`…/compact` | 索引列表、"索引操作"菜单 |
| `…/documents`、`…/documents/fetch`、`…/delete`、`…/delete-batch`、`…/edit` | "文档"标签页 |
| `…/search`、`…/facet-search`、`…/similar` | "搜索"标签页 |
| `…/settings` 以及所有 `…/settings/*` | "设置"标签页 |
| 索引的 `…/stats` | "统计"标签页 |
| `/tasks`、`/tasks/cancel`、`/batches` | "任务" |
| `/keys` | "API Keys"（tenant token 在程序内签发） |
| `/dumps`、`/snapshots`、`/export`、`/experimental-features`、`/webhooks`、`/network`、`/logs/stderr`、`/metrics`、`/tasks/compact` | "运维" |
| `/multi-search`、`/chats`、`/dynamic-search-rules` 及其他 | "请求面板" |

## 安装

在 [Releases](../../releases) 页面下载对应系统的安装包。

| 系统 | 安装包 | 说明 |
|------|--------|------|
| macOS（Apple 芯片） | `msm-<版本>-darwin-arm64.zip` | 解压后把程序拖到"应用程序"。程序没有经过公证：第一次打开时请右键点击程序选择"打开"，或执行 `xattr -dr com.apple.quarantine "/Applications/Meilisearch Manager.app"`。 |
| macOS（Intel） | `msm-<版本>-darwin-amd64.zip` | 同上。 |
| Windows 10/11（x64） | `msm-<版本>-windows-amd64.exe` | 使用 Windows 10/11 自带的 WebView2。程序没有签名，SmartScreen 可能会提示一次：点击"更多信息 → 仍要运行"。 |
| Windows 11（ARM） | `msm-<版本>-windows-arm64.exe` | 同上。 |
| Debian 12+ / Ubuntu 22.04+ | `meilisearch-manager_<版本>_amd64.deb`<br>`meilisearch-manager_<版本>_arm64.deb` | `sudo apt install ./meilisearch-manager_<版本>_<架构>.deb` 会自动安装依赖并添加菜单项。卸载：`sudo apt remove meilisearch-manager`。 |
| 其他 Linux | `msm-<版本>-linux-amd64`<br>`msm-<版本>-linux-arm64` | 单个可执行文件，需要 GTK 3、WebKit2GTK 4.1 和 glibc 2.34+。先执行一次 `chmod +x`。 |

## 配置

**在程序中配置：**点击"连接"旁的 **+** 添加连接；鼠标移到连接上点击铅笔图标可以编辑、复制或删除。"测试连接"会用当前填写的内容连接一次，确认无误后再保存。编辑时 API Key 和密码留空表示保留原值：已保存的密钥不会在界面中显示。

![连接编辑](docs/screenshots/conn-editor-zh-CN.png)

**直接编辑配置文件：**连接保存在 YAML 文件中，也可以手工编辑（点击"打开配置文件"会用文本编辑器打开，改完后点击"重新加载"）。程序只改写你修改的那一项，保留文件中的注释。第一次启动时会在下面的位置生成带注释的模板：

| 系统 | 位置 |
|------|------|
| macOS | `~/Library/Application Support/meilisearch-manager/config.yaml` |
| Windows | `%AppData%\meilisearch-manager\config.yaml` |
| Linux | `~/.config/meilisearch-manager/config.yaml`（或 `$XDG_CONFIG_HOME/...`） |

设置环境变量 `MSM_CONFIG=/path/to/config.yaml` 可以使用其他配置文件。

```yaml
connections:
  - name: 本地
    url: http://127.0.0.1:7700
    api_key: "masterKey"

  - name: 生产
    url: http://10.0.1.20:7700     # 从跳板机访问的地址
    api_key: "..."
    read_only: true
    ssh:
      host: jump.example.com
      user: deploy
      key_file: ~/.ssh/id_ed25519
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `name` | 是 | 显示名称，不能重复 |
| `url` | 是 | Meilisearch 的 `http://` 或 `https://` 地址；经反向代理挂在子路径下时带上路径；配置了 `ssh` 时填写从跳板机访问的地址 |
| `api_key` | 否 | API Key，以 `Authorization: Bearer` 发送。管理用途请用 master key 或 admin key；只有搜索权限的 Key 只能浏览和搜索 |
| `skip_tls_verify` | 否 | `true` 时不校验 HTTPS 证书（自签名证书） |
| `read_only` | 否 | `true` 时只发送查询类请求 |
| `ssh.host` | 使用 `ssh` 时 | 跳板机地址 |
| `ssh.port` | 否 | 默认 22 |
| `ssh.user` | 使用 `ssh` 时 | 登录用户 |
| `ssh.key_file` | 私钥文件登录时 | 私钥文件 |
| `ssh.passphrase` | 否 | `key_file` 的密码（私钥有密码时） |
| `ssh.password` | 密码登录时 | 登录密码（也用于 keyboard-interactive 认证） |

登录方式由填写的字段决定，只会使用选定的那一种：

| 方式 | 字段 | 使用 |
|------|------|------|
| SSH agent（默认） | `key_file` 和 `password` 都不填 | SSH agent 中的私钥，以及 `~/.ssh/id_ed25519`、`id_ecdsa`、`id_rsa`（不带密码的）。终端里能直接 `ssh` 上跳板机时选这个 |
| 私钥文件 | `key_file`（和 `passphrase`） | 只使用这个私钥 |
| 密码 | `password` | 只使用密码 |

同时填写 `key_file` 和 `password` 会报错。未知字段会被拒绝，所以 `ulr` 这样的拼写错误会直接提示，不会被悄悄忽略。界面偏好（主题、语言）保存在配置文件旁边的 `settings.json` 中。

### SSH 主机指纹

跳板机的主机密钥会和 `~/.ssh/known_hosts` 以及配置文件旁边程序自己的 `known_hosts` 比对。两处都没有记录的密钥会显示指纹请你核对（可以请跳板机管理员执行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 查看），确认后记录到程序自己的文件中。与已记录的密钥不一致时会拒绝连接；查明原因后，从 `known_hosts` 中删除旧记录即可。

> **安全提示：**API Key、密码和私钥密码以明文保存在配置文件中，文件权限为只有当前用户可读（0600）。请使用只包含所需权限的 Key，只需要查看的服务器请设置 `read_only`，不要把配置文件提交到代码仓库。

## 快捷键

| 操作 | 快捷键 |
|------|--------|
| 打开文档或任务 | 单击 |
| 发送请求面板中的请求、提交编辑框 | Ctrl/⌘ + Enter |
| 收起 / 展开连接栏 | Ctrl/⌘ + B |
| 刷新 | F5、Ctrl/⌘ + R |
| 确认 / 关闭对话框，关闭侧边面板 | Enter / Esc |

## 从源码构建

需要 Go 1.27+ 和 [Wails](https://wails.io) CLI v2.17.2。前端没有构建步骤：界面是普通的 HTML、CSS 和 JavaScript，加上随项目提供的 Alpine.js，不需要 Node.js。

```sh
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2
wails dev                                   # 开发模式运行（自动重载）
scripts/build.sh                            # 构建安装包到 dist/
```

- **macOS**：`scripts/build.sh darwin` 构建两种架构（需要 Xcode 命令行工具）。
- **Windows**：可以在 macOS 或 Linux 上交叉编译（`scripts/build.sh windows`）。
- **Linux**：需要 `libgtk-3-dev` 和 `libwebkit2gtk-4.1-dev`，并加上 `-tags webkit2_41`。

本机没有 Go 也可以：所有脚本都可以使用带完整工具链的 Docker 镜像，`scripts/dev.sh <命令>` 会在镜像里执行任意命令，Linux 上的 `scripts/build.sh` 就是这样构建 Linux 和 Windows 安装包的。macOS 安装包只能在 Mac 上构建；GitHub Actions 工作流（[`.github/workflows/build.yml`](.github/workflows/build.yml)）会在每次推送时构建所有安装包（macOS、Windows、Linux，均包含 x86-64 和 ARM64），并在推送 `v*` 标签时发布 Release。

## 开发

```sh
scripts/test.sh                 # 全部测试：单元、集成、界面（Docker 中的 Meilisearch 1.57、1.20、1.60 和 SSH 服务器）
scripts/dev.sh go test ./...    # 只运行单元测试
scripts/build.sh linux && scripts/gui-smoke.sh /tmp/shots   # 在 Xvfb 上运行真实程序并截图
```

```
main.go, app.go, api.go, ops.go, errors.go, settings.go   Wails 绑定
internal/meili       HTTP 客户端、只读接口判断、导入文件分批
internal/tunnel      SSH 跳板机：认证、known_hosts、重连
internal/config      配置文件：定位、解析、校验、原地编辑
internal/i18n        后端提示信息（简体、繁体、英文）
frontend/            index.html、app.js + views-*.js（Alpine.js）、json.js（无损 JSON）、
                     routes.js（API 接口列表）、format.js、i18n.js、icons.js、style.css
scripts/             构建、测试、示例数据和截图脚本
```

提交 Pull Request 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 已知限制

- Meilisearch 的修改都是异步任务：程序会显示任务已提交，并在完成时提示；完成之前搜索看到的还是旧数据。
- 导出时按 offset 分页读取文档，索引非常大（数百万文档）时会变慢。
- 每个连接只支持一台跳板机，不读取 `ProxyJump` 链和 `~/.ssh/config`。Windows 上不使用 SSH agent。
- 流式接口（`/logs/stream`、`/tasks/stream`）可以在请求面板中打开，停止后显示已收到的内容。

## 许可证

[MIT](LICENSE)。第三方组件及其许可证见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。Meilisearch 是 Meili SAS 的商标，本项目与其没有关联。
