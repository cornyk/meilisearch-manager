// Package i18n translates backend messages (errors, dialog titles, …).
// UI strings live in frontend/i18n.js; both sides use the same language codes.
package i18n

import (
	"fmt"
	"strings"
	"sync/atomic"
)

// Supported languages.
const (
	ZhCN = "zh-CN"
	ZhTW = "zh-TW"
	En   = "en"
)

// Languages lists the supported languages.
var Languages = []string{ZhCN, ZhTW, En}

var current atomic.Value

func init() { current.Store(ZhCN) }

// Normalize maps a system or user language tag to a supported language.
// Traditional Chinese regions map to zh-TW, other Chinese to zh-CN, the rest to en.
func Normalize(lang string) string {
	l := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(lang), "_", "-"))
	switch {
	case l == "":
		return ""
	case strings.HasPrefix(l, "zh-tw"), strings.HasPrefix(l, "zh-hk"), strings.HasPrefix(l, "zh-mo"), strings.HasPrefix(l, "zh-hant"):
		return ZhTW
	case strings.HasPrefix(l, "zh"):
		return ZhCN
	default:
		return En
	}
}

// Set switches the current language. Empty input is ignored.
func Set(lang string) {
	if n := Normalize(lang); n != "" {
		current.Store(n)
	}
}

// Current returns the current language.
func Current() string { return current.Load().(string) }

// T returns the message for key in the current language, formatted with args.
// It falls back to Simplified Chinese and then to the key itself.
func T(key string, args ...any) string {
	m, ok := messages[key]
	if !ok {
		return key
	}
	s := m[Current()]
	if s == "" {
		s = m[ZhCN]
	}
	if len(args) > 0 {
		return fmt.Sprintf(s, args...)
	}
	return s
}

// Errorf returns a translated error. The last error argument, if any, is
// wrapped so errors.Is / errors.As keep working.
func Errorf(key string, args ...any) error {
	msg := T(key, args...)
	for i := len(args) - 1; i >= 0; i-- {
		if err, ok := args[i].(error); ok {
			return &wrapped{msg: msg, err: err}
		}
	}
	return &wrapped{msg: msg}
}

type wrapped struct {
	msg string
	err error
}

func (w *wrapped) Error() string { return w.msg }
func (w *wrapped) Unwrap() error { return w.err }

type msg = map[string]string

var messages = map[string]msg{
	// Config
	"cfg.parse":           {ZhCN: "配置文件格式错误: %v", ZhTW: "設定檔格式錯誤: %v", En: "Invalid config file: %v"},
	"cfg.unknownfield":    {ZhCN: "第 %s 行：未知字段 %s", ZhTW: "第 %s 行：未知欄位 %s", En: "line %s: unknown field %s"},
	"cfg.nth":             {ZhCN: "第 %d 个连接", ZhTW: "第 %d 個連線", En: "connection #%d"},
	"cfg.dup":             {ZhCN: "连接名称重复: %s", ZhTW: "連線名稱重複: %s", En: "Duplicate connection name: %s"},
	"cfg.notfound":        {ZhCN: "连接不存在: %s", ZhTW: "連線不存在: %s", En: "Connection not found: %s"},
	"cfg.noname":          {ZhCN: "缺少 name", ZhTW: "缺少 name", En: "missing name"},
	"cfg.nourl":           {ZhCN: "缺少 url", ZhTW: "缺少 url", En: "missing url"},
	"cfg.badurl":          {ZhCN: "url 需要是 http:// 或 https:// 开头的地址，例如 http://127.0.0.1:7700（不能带用户名、查询参数或 #）: %q", ZhTW: "url 需要是 http:// 或 https:// 開頭的位址，例如 http://127.0.0.1:7700（不能帶使用者名稱、查詢參數或 #）: %q", En: "url must be an http:// or https:// address such as http://127.0.0.1:7700 (no user name, query or #): %q"},
	"cfg.badkey":          {ZhCN: "api_key 不能包含换行", ZhTW: "api_key 不能包含換行", En: "api_key must not contain line breaks"},
	"cfg.nohost":          {ZhCN: "缺少 %s", ZhTW: "缺少 %s", En: "missing %s"},
	"cfg.badhost":         {ZhCN: "%s 只填主机名或 IP，不要带协议、路径或端口: %q", ZhTW: "%s 只填主機名稱或 IP，不要帶協定、路徑或連接埠: %q", En: "%s must be a host name or IP, without scheme, path or port: %q"},
	"cfg.badport":         {ZhCN: "%s 需要在 1 到 65535 之间: %d", ZhTW: "%s 需介於 1 到 65535 之間: %d", En: "%s must be between 1 and 65535: %d"},
	"cfg.badporttext":     {ZhCN: "%s 需要是数字: %q", ZhTW: "%s 必須是數字: %q", En: "%s must be a number: %q"},
	"cfg.nouser":          {ZhCN: "缺少 ssh.user", ZhTW: "缺少 ssh.user", En: "missing ssh.user"},
	"cfg.authboth":        {ZhCN: "ssh 中 password 和 key_file 只能填一个：用密码登录就删掉 key_file，用私钥登录就删掉 password", ZhTW: "ssh 中 password 和 key_file 只能填一個：用密碼登入就刪掉 key_file，用私鑰登入就刪掉 password", En: "ssh: set either password or key_file, not both (remove key_file for password login, password for key login)"},
	"cfg.passphrasenokey": {ZhCN: "ssh.passphrase 是私钥文件的密码，需要同时填写 ssh.key_file", ZhTW: "ssh.passphrase 是私鑰檔案的密碼，需要同時填寫 ssh.key_file", En: "ssh.passphrase is the passphrase of ssh.key_file, which is missing"},
	"cfg.nopassword":      {ZhCN: "缺少 ssh.password（密码登录）", ZhTW: "缺少 ssh.password（密碼登入）", En: "missing ssh.password (password login)"},
	"cfg.nokeyfile":       {ZhCN: "缺少 ssh.key_file（私钥文件登录）", ZhTW: "缺少 ssh.key_file（私鑰檔案登入）", En: "missing ssh.key_file (key file login)"},
	"cfg.badauth":         {ZhCN: "未知的登录方式 %q", ZhTW: "未知的登入方式 %q", En: "unknown login method %q"},
	"cfg.write":           {ZhCN: "保存配置文件失败: %v", ZhTW: "儲存設定檔失敗: %v", En: "Failed to save the config file: %v"},
	"cfg.broken":          {ZhCN: "配置文件当前有错误，请先在文本编辑器中修正: %v", ZhTW: "設定檔目前有錯誤，請先在文字編輯器中修正: %v", En: "The config file has errors; fix it in a text editor first: %v"},
	"cfg.pathunknown":     {ZhCN: "配置文件路径未知", ZhTW: "設定檔路徑未知", En: "Config file path is unknown"},
	"cfg.notloaded":       {ZhCN: "配置尚未加载", ZhTW: "設定尚未載入", En: "Config not loaded"},
	"cfg.templatefail":    {ZhCN: "创建配置模板失败: %v", ZhTW: "建立設定範本失敗: %v", En: "Failed to create config template: %v"},
	"cfg.settingsfail":    {ZhCN: "保存设置失败: %v", ZhTW: "儲存設定失敗: %v", En: "Failed to save settings: %v"},

	// Connecting
	"net.refused":       {ZhCN: "无法连接到 %s：连接被拒绝，请检查地址、端口以及 Meilisearch 是否在运行", ZhTW: "無法連線到 %s：連線被拒絕，請檢查位址、連接埠以及 Meilisearch 是否在執行", En: "Cannot connect to %s: connection refused; check the address, the port and that Meilisearch is running"},
	"net.timeout":       {ZhCN: "连接 %s 超时，请检查地址和网络", ZhTW: "連線 %s 逾時，請檢查位址與網路", En: "Connecting to %s timed out; check the address and network"},
	"net.dns":           {ZhCN: "无法解析主机名 %s", ZhTW: "無法解析主機名稱 %s", En: "Cannot resolve host name %s"},
	"net.other":         {ZhCN: "无法连接到 %s: %v", ZhTW: "無法連線到 %s: %v", En: "Cannot connect to %s: %v"},
	"net.lost":          {ZhCN: "与服务器的连接已断开: %v", ZhTW: "與伺服器的連線已中斷: %v", En: "Lost the connection to the server: %v"},
	"net.slow":          {ZhCN: "服务器在规定时间内没有响应，请检查网络，或稍后再试", ZhTW: "伺服器在規定時間內沒有回應，請檢查網路，或稍後再試", En: "The server did not answer in time; check the network or try again later"},
	"net.cert":          {ZhCN: "服务器的 HTTPS 证书无法验证: %v。如果是自签名证书，可以在连接设置中勾选“不校验证书”", ZhTW: "伺服器的 HTTPS 憑證無法驗證: %v。如果是自簽憑證，可以在連線設定中勾選「不驗證憑證」", En: "The server's HTTPS certificate could not be verified: %v. For a self-signed certificate, enable \"Skip certificate check\" in the connection settings"},
	"net.nottls":        {ZhCN: "地址的协议不对：服务器使用的是 HTTP，请把 url 改成 http:// 开头", ZhTW: "位址的協定不對：伺服器使用的是 HTTP，請把 url 改成 http:// 開頭", En: "Wrong scheme: the server speaks plain HTTP; change the url to start with http://"},
	"ssh.auth.password": {ZhCN: "跳板机 %s 登录失败：用户名或密码不正确", ZhTW: "跳板機 %s 登入失敗：使用者名稱或密碼不正確", En: "Login to jump host %s failed: wrong user or password"},
	"ssh.auth.key":      {ZhCN: "跳板机 %s 登录失败：不接受这个私钥（或用户名不对）。请确认对应的公钥已加入跳板机的 authorized_keys", ZhTW: "跳板機 %s 登入失敗：不接受這個私鑰（或使用者名稱不對）。請確認對應的公鑰已加入跳板機的 authorized_keys", En: "Login to jump host %s failed: it does not accept this key (or the user is wrong). Check that the public key is in the jump host's authorized_keys"},
	"ssh.auth.agent":    {ZhCN: "跳板机 %s 登录失败：不接受 SSH agent 和 ~/.ssh 默认私钥中的任何一个（或用户名不对）。可以用 ssh-add -l 查看 agent 里的私钥，或改用私钥文件、密码登录", ZhTW: "跳板機 %s 登入失敗：不接受 SSH agent 和 ~/.ssh 預設私鑰中的任何一個（或使用者名稱不對）。可以用 ssh-add -l 查看 agent 裡的私鑰，或改用私鑰檔案、密碼登入", En: "Login to jump host %s failed: it accepts none of the SSH agent's keys or the default keys in ~/.ssh (or the user is wrong). List the agent's keys with ssh-add -l, or log in with a key file or a password"},
	"ssh.noauth":        {ZhCN: "所选登录方式缺少私钥文件或密码", ZhTW: "所選登入方式缺少私鑰檔案或密碼", En: "The chosen login method needs a key file or a password"},
	"ssh.noagent":       {ZhCN: "没有可用的 SSH agent 私钥：agent 没有运行或其中没有私钥，~/.ssh 下也没有可直接使用的默认私钥。请先执行 ssh-add 添加私钥，或改用私钥文件、密码登录", ZhTW: "沒有可用的 SSH agent 私鑰：agent 沒有執行或其中沒有私鑰，~/.ssh 下也沒有可直接使用的預設私鑰。請先執行 ssh-add 加入私鑰，或改用私鑰檔案、密碼登入", En: "No SSH agent keys: the agent is not running or holds no keys, and ~/.ssh has no default key usable without a passphrase. Add a key with ssh-add, or log in with a key file or a password"},
	"ssh.passphrase":    {ZhCN: "私钥有密码保护，请填写私钥密码", ZhTW: "私鑰有密碼保護，請填寫私鑰密碼", En: "The private key is encrypted; enter its passphrase"},
	"ssh.keyfile":       {ZhCN: "无法读取私钥 %s: %v", ZhTW: "無法讀取私鑰 %s: %v", En: "Cannot read the private key %s: %v"},
	"ssh.changed":       {ZhCN: "跳板机 %s 的主机密钥和之前记录的不一致（现在是 %s %s）。可能是服务器重装，也可能是有人冒充。确认是服务器更换了密钥后，请从 known_hosts 中删除旧记录再连接", ZhTW: "跳板機 %s 的主機金鑰和先前記錄的不一致（現在是 %s %s）。可能是伺服器重裝，也可能是有人冒充。確認是伺服器更換了金鑰後，請從 known_hosts 中刪除舊記錄再連線", En: "The host key of jump host %s differs from the recorded one (now %s %s). The server may have been reinstalled, or someone may be impersonating it. If you are sure the key changed legitimately, remove the old entry from known_hosts and connect again"},
	"ssh.unknownkey":    {ZhCN: "尚未确认跳板机 %s 的主机密钥", ZhTW: "尚未確認跳板機 %s 的主機金鑰", En: "The host key of jump host %s has not been confirmed"},
	"ssh.keymismatch":   {ZhCN: "跳板机的主机密钥在确认期间发生了变化，请重新连接", ZhTW: "跳板機的主機金鑰在確認期間發生了變化，請重新連線", En: "The jump host key changed while you were confirming it; connect again"},
	"ssh.target":        {ZhCN: "跳板机无法连接到 Meilisearch %s: %v", ZhTW: "跳板機無法連線到 Meilisearch %s: %v", En: "The jump host cannot reach Meilisearch at %s: %v"},
	"ssh.targettimeout": {ZhCN: "跳板机连接 Meilisearch %s 超时，请检查地址是否是从跳板机可以访问的地址", ZhTW: "跳板機連線 Meilisearch %s 逾時，請檢查位址是否是從跳板機可以存取的位址", En: "The jump host timed out connecting to Meilisearch at %s; check that the address is reachable from the jump host"},
	"ssh.closed":        {ZhCN: "跳板机 %s 在登录前断开了连接。可能是登录失败次数过多被暂时限制，或 sshd 不允许这个用户或来源地址，请稍后再试或联系运维", ZhTW: "跳板機 %s 在登入前中斷了連線。可能是登入失敗次數過多被暫時限制，或 sshd 不允許這個使用者或來源位址，請稍後再試或聯絡維運", En: "Jump host %s closed the connection before login. It may be temporarily blocking you after failed logins, or not allow this user or source address; try again later or ask your ops team"},
	"ssh.jump":          {ZhCN: "无法连接到跳板机 %s: %v", ZhTW: "無法連線到跳板機 %s: %v", En: "Cannot connect to jump host %s: %v"},

	// Meilisearch answers
	"api.nokey":     {ZhCN: "服务器要求 API Key：请在连接设置中填写 API Key", ZhTW: "伺服器要求 API Key：請在連線設定中填寫 API Key", En: "The server requires an API key; enter one in the connection settings"},
	"api.badkey":    {ZhCN: "API Key 无效，或没有执行这个操作的权限", ZhTW: "API Key 無效，或沒有執行這個操作的權限", En: "The API key is invalid, or may not perform this action"},
	"api.error":     {ZhCN: "Meilisearch 返回错误: %s（%s）", ZhTW: "Meilisearch 回傳錯誤: %s（%s）", En: "Meilisearch error: %s (%s)"},
	"api.denied":    {ZhCN: "服务器拒绝了请求（HTTP %d），请检查 API Key", ZhTW: "伺服器拒絕了請求（HTTP %d），請檢查 API Key", En: "The server refused the request (HTTP %d); check the API key"},
	"api.http":      {ZhCN: "服务器返回 HTTP %d: %s。地址可能不是 Meilisearch，或中间的代理出错", ZhTW: "伺服器回傳 HTTP %d: %s。位址可能不是 Meilisearch，或中間的代理出錯", En: "The server answered HTTP %d: %s. The address may not be Meilisearch, or a proxy in between failed"},
	"api.badpath":   {ZhCN: "请求路径不合法，需要以 / 开头且不能包含空格、# 或 ..: %s", ZhTW: "請求路徑不合法，需要以 / 開頭且不能包含空白、# 或 ..: %s", En: "Invalid request path; it must start with / and contain no spaces, # or ..: %s"},
	"api.badmethod": {ZhCN: "不支持的请求方法 %s", ZhTW: "不支援的請求方法 %s", En: "Unsupported method %s"},

	// App layer
	"app.readonly":      {ZhCN: "连接“%s”是只读模式，不能修改", ZhTW: "連線「%s」是唯讀模式，不能修改", En: "Connection \"%s\" is read-only"},
	"app.connbusy":      {ZhCN: "这个连接上还有导入、导出等操作在运行，请等它结束或先取消", ZhTW: "這個連線上還有匯入、匯出等操作在執行，請等它結束或先取消", En: "An operation such as an import or export is still running on this connection; wait for it or cancel it first"},
	"app.consolecancel": {ZhCN: "请求已取消", ZhTW: "請求已取消", En: "Request cancelled"},
	"imp.badformat":     {ZhCN: "不支持的文件格式 %q（支持 JSON、NDJSON、CSV）", ZhTW: "不支援的檔案格式 %q（支援 JSON、NDJSON、CSV）", En: "Unsupported file format %q (JSON, NDJSON and CSV are supported)"},
	"imp.badfile":       {ZhCN: "文件不是有效的 %s：已提交 %d 个文档后在这里出错：%v。已提交的部分会正常导入。", ZhTW: "檔案不是有效的 %s：已提交 %d 個文件後在這裡出錯：%v。已提交的部分會正常匯入。", En: "The file is not valid %s: after %d documents were sent, reading stopped at: %v. What was sent is imported."},
	"imp.baddelim":      {ZhCN: "CSV 分隔符只能是一个字符: %q", ZhTW: "CSV 分隔符號只能是一個字元: %q", En: "The CSV delimiter must be one character: %q"},
	"tok.nokey":         {ZhCN: "请选择用于签名的 API Key", ZhTW: "請選擇用於簽章的 API Key", En: "Choose the API key to sign with"},
	"tok.badrules":      {ZhCN: "searchRules 不是有效的 JSON: %v", ZhTW: "searchRules 不是有效的 JSON: %v", En: "searchRules is not valid JSON: %v"},
	"tok.past":          {ZhCN: "过期时间需要晚于现在", ZhTW: "過期時間需要晚於現在", En: "The expiry must be in the future"},
	"dlg.export":        {ZhCN: "导出文档", ZhTW: "匯出文件", En: "Export documents"},
	"dlg.import":        {ZhCN: "选择要导入的文档文件", ZhTW: "選擇要匯入的文件檔案", En: "Choose a document file to import"},
	"dlg.save":          {ZhCN: "保存", ZhTW: "儲存", En: "Save"},

	"app.title": {ZhCN: "Meilisearch 管理器", ZhTW: "Meilisearch 管理器", En: "Meilisearch Manager"},

	// macOS menu
	"menu.edit": {ZhCN: "编辑", ZhTW: "編輯", En: "Edit"},
}
