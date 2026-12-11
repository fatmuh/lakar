// Deep link `lakar://join?server=<origin>&token=<token>`: halaman web (mis. https://app.lakar.dev) menyerahkan
// undangan room ke aplikasi desktop. Aplikasi hanya membuka dialog Join viewer (`/app/#/join?…`) yang sudah
// terisi; pengguna tetap menekan Join sendiri. Situs jahat tidak bisa membuat aplikasi tersambung diam-diam.
//
// Modul ini murni (tanpa AppHandle) agar parser dan antrean bisa diuji `cargo test` tanpa jendela.

use tauri::Url;

/// Skema URL yang didaftarkan (`plugins.deep-link.desktop.schemes` di tauri.conf.json).
pub const SCHEME: &str = "lakar";
/// Batas panjang deep link mentah; undangan sah jauh lebih pendek.
const MAX_LINK_LEN: usize = 4096;
/// Batas panjang origin server.
const MAX_SERVER_LEN: usize = 2048;
/// Batas panjang token room.
const MAX_TOKEN_LEN: usize = 200;
/// Batas panjang nama file (karakter) dari parameter `name`.
const MAX_NAME_CHARS: usize = 120;

/// Undangan room yang lolos validasi.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JoinLink {
    /// Origin server ternormalisasi (`wss://host[:port]`), tanpa path, query, atau userinfo.
    pub server: String,
    /// Token capability room (`[A-Za-z0-9_-]{1,200}`).
    pub token: String,
    /// Nama file (kosmetik, dari link web `/r/<nama>`) untuk judul room di aplikasi. Tidak valid → diabaikan.
    pub name: Option<String>,
}

/// Alasan deep link ditolak. Sengaja tanpa isi URL: token adalah capability dan tidak boleh masuk log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reject {
    TooLong,
    NotUrl,
    WrongScheme,
    WrongTarget,
    UnexpectedPart,
    MissingServer,
    MissingToken,
    DuplicateParam,
    BadServer,
    BadToken,
}

impl std::fmt::Display for Reject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Reject::TooLong => "terlalu panjang",
            Reject::NotUrl => "bukan URL",
            Reject::WrongScheme => "skema bukan lakar",
            Reject::WrongTarget => "target bukan join",
            Reject::UnexpectedPart => "ada userinfo, port, atau fragment",
            Reject::MissingServer => "parameter server kosong atau tidak ada",
            Reject::MissingToken => "parameter token kosong atau tidak ada",
            Reject::DuplicateParam => "parameter server/token ganda",
            Reject::BadServer => "server bukan origin ws/wss/http/https",
            Reject::BadToken => "token berisi karakter tidak sah atau terlalu panjang",
        };
        f.write_str(text)
    }
}

/// Validasi ketat `lakar://join?server=…&token=…`. Bentuk `lakar://join/?…` dan `lakar:join?…` juga diterima
/// (beberapa browser/OS menambah atau membuang `//` dan `/`). Parameter lain diabaikan.
pub fn parse_join_link(raw: &str) -> Result<JoinLink, Reject> {
    if raw.len() > MAX_LINK_LEN {
        return Err(Reject::TooLong);
    }
    let url = Url::parse(raw.trim()).map_err(|_| Reject::NotUrl)?;
    if url.scheme() != SCHEME {
        return Err(Reject::WrongScheme);
    }
    // `lakar://join` → host `join`; `lakar:join` / `lakar:///join` → tanpa host, path `join`.
    let target = match url.host_str().filter(|h| !h.is_empty()) {
        Some(host) if url.path().is_empty() || url.path() == "/" => host,
        Some(_) => return Err(Reject::WrongTarget),
        None => url.path().trim_start_matches('/'),
    };
    if target != "join" {
        return Err(Reject::WrongTarget);
    }
    if !url.username().is_empty() || url.password().is_some() || url.port().is_some() || url.fragment().is_some() {
        return Err(Reject::UnexpectedPart);
    }
    let (mut server, mut token, mut name) = (None, None, None);
    for (key, value) in url.query_pairs() {
        let slot = match key.as_ref() {
            "server" => &mut server,
            "token" => &mut token,
            "name" => {
                // Opsional dan kosmetik: nama ganda/tidak valid tidak menolak undangan.
                if name.is_none() {
                    name = parse_name(&value);
                }
                continue;
            }
            _ => continue,
        };
        if slot.replace(value.into_owned()).is_some() {
            return Err(Reject::DuplicateParam);
        }
    }
    let server = server.filter(|s| !s.is_empty()).ok_or(Reject::MissingServer)?;
    let token = token.filter(|t| !t.is_empty()).ok_or(Reject::MissingToken)?;
    Ok(JoinLink { server: parse_server(&server)?, token: parse_token(token)?, name })
}

/// Nama file kosmetik: dipangkas, tanpa karakter kontrol, maksimal `MAX_NAME_CHARS`; kosong → None.
fn parse_name(raw: &str) -> Option<String> {
    let clean: String = raw.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect();
    let clean = clean.trim().to_string();
    (!clean.is_empty()).then_some(clean)
}

/// Origin server sync: ws/wss/http/https, tanpa userinfo, path selain `/`, query, atau fragment.
fn parse_server(raw: &str) -> Result<String, Reject> {
    if raw.len() > MAX_SERVER_LEN {
        return Err(Reject::BadServer);
    }
    let url = Url::parse(raw).map_err(|_| Reject::BadServer)?;
    let allowed = matches!(url.scheme(), "ws" | "wss" | "http" | "https");
    let clean = url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.host_str().is_some_and(|h| !h.is_empty());
    if !allowed || !clean {
        return Err(Reject::BadServer);
    }
    // Serialisasi origin: host huruf kecil/punycode, port bawaan dibuang, tanpa `/` di akhir.
    Ok(url.origin().ascii_serialization())
}

fn parse_token(token: String) -> Result<String, Reject> {
    let valid = token.len() <= MAX_TOKEN_LEN && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if valid {
        Ok(token)
    } else {
        Err(Reject::BadToken)
    }
}

/// Percent-encoding komponen URL (setara `encodeURIComponent` minus `!'()*`): hanya unreserved RFC 3986 dibiarkan.
fn encode_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// URL viewer untuk undangan: `<daemon>/app/#/join?server=<enc>&token=<enc>[&name=<enc>]` (route `join` viewer, files.ts).
pub fn join_url(daemon_base: &str, link: &JoinLink) -> String {
    let name = link.name.as_deref().map(|n| format!("&name={}", encode_component(n))).unwrap_or_default();
    format!(
        "{daemon_base}/app/#/join?server={}&token={}{name}",
        encode_component(&link.server),
        encode_component(&link.token)
    )
}

/// Halaman viewer lakard generasi ini (`http://127.0.0.1:<port>/app/…`), bukan layar mulai atau port lama.
pub fn is_viewer_url(url: &Url, port: u16) -> bool {
    port != 0
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.path().starts_with("/app/")
}

/// Antrean undangan untuk jendela utama. Undangan yang datang saat jendela belum menampilkan viewer (cold start,
/// lakard masih start/gagal, restart) disimpan dan dibuka begitu viewer selesai dimuat; yang terbaru menang.
#[derive(Debug, Default)]
pub struct JoinQueue {
    pending: Option<JoinLink>,
    /// Jendela sedang menampilkan (atau memuat) viewer lakard.
    on_viewer: bool,
}

impl JoinQueue {
    /// Undangan baru. `Some` = navigasikan sekarang (viewer sudah tampil dan lakard siap), `None` = diantrekan.
    pub fn offer(&mut self, link: JoinLink, daemon_usable: bool) -> Option<JoinLink> {
        if self.on_viewer && daemon_usable {
            self.pending = None;
            return Some(link);
        }
        self.pending = Some(link);
        None
    }

    /// Event muat halaman jendela utama. `Some` = undangan yang tertunda, navigasikan sekarang.
    pub fn page_load(&mut self, url: &Url, finished: bool, port: u16) -> Option<JoinLink> {
        self.on_viewer = is_viewer_url(url, port);
        if self.on_viewer && finished {
            self.pending.take()
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "abc_DEF-123";

    fn link(server: &str) -> String {
        format!("lakar://join?server={}&token={TOKEN}", encode_component(server))
    }

    #[test]
    fn accepts_valid_invite() {
        let want = JoinLink { server: "wss://sync.lakar.dev".into(), token: TOKEN.into(), name: None };
        assert_eq!(parse_join_link(&link("wss://sync.lakar.dev")), Ok(want.clone()));
        // Server tidak di-encode, `/` di akhir server, `/` setelah host, bentuk tanpa `//`, skema huruf besar.
        assert_eq!(parse_join_link(&format!("lakar://join?server=wss://sync.lakar.dev/&token={TOKEN}")), Ok(want.clone()));
        assert_eq!(parse_join_link(&format!("lakar://join/?token={TOKEN}&server=wss%3A%2F%2Fsync.lakar.dev")), Ok(want.clone()));
        assert_eq!(parse_join_link(&format!("lakar:join?server=wss://sync.lakar.dev&token={TOKEN}")), Ok(want.clone()));
        assert_eq!(parse_join_link(&format!("lakar:///join?server=wss://sync.lakar.dev&token={TOKEN}")), Ok(want.clone()));
        assert_eq!(parse_join_link(&format!("LAKAR://join?server=wss://sync.lakar.dev&token={TOKEN}&v=1")), Ok(want));
        // Port non-bawaan dipertahankan, port bawaan dibuang; http(s) dan ws juga sah.
        assert_eq!(parse_join_link(&link("ws://127.0.0.1:8787")).unwrap().server, "ws://127.0.0.1:8787");
        assert_eq!(parse_join_link(&link("https://Sync.Lakar.dev:443")).unwrap().server, "https://sync.lakar.dev");
        assert_eq!(parse_join_link(&link("http://[::1]:9000")).unwrap().server, "http://[::1]:9000");
    }

    #[test]
    fn rejects_wrong_scheme() {
        for raw in [
            format!("https://join?server=wss://a.dev&token={TOKEN}"),
            format!("lakarx://join?server=wss://a.dev&token={TOKEN}"),
            "not a url".to_string(),
        ] {
            assert!(matches!(parse_join_link(&raw), Err(Reject::WrongScheme | Reject::NotUrl)), "{raw}");
        }
    }

    #[test]
    fn rejects_wrong_host_or_path() {
        for raw in [
            format!("lakar://open?server=wss://a.dev&token={TOKEN}"),
            format!("lakar://JOIN?server=wss://a.dev&token={TOKEN}"),
            format!("lakar://join/extra?server=wss://a.dev&token={TOKEN}"),
            format!("lakar://evil.dev/join?server=wss://a.dev&token={TOKEN}"),
            format!("lakar:///joinx?server=wss://a.dev&token={TOKEN}"),
        ] {
            assert_eq!(parse_join_link(&raw), Err(Reject::WrongTarget), "{raw}");
        }
        for raw in [
            format!("lakar://u:p@join?server=wss://a.dev&token={TOKEN}"),
            format!("lakar://join:1?server=wss://a.dev&token={TOKEN}"),
            format!("lakar://join?server=wss://a.dev&token={TOKEN}#x"),
        ] {
            assert_eq!(parse_join_link(&raw), Err(Reject::UnexpectedPart), "{raw}");
        }
    }

    #[test]
    fn rejects_missing_or_duplicate_params() {
        assert_eq!(parse_join_link("lakar://join?server=wss://a.dev"), Err(Reject::MissingToken));
        assert_eq!(parse_join_link("lakar://join?server=wss://a.dev&token="), Err(Reject::MissingToken));
        assert_eq!(parse_join_link(&format!("lakar://join?token={TOKEN}")), Err(Reject::MissingServer));
        assert_eq!(parse_join_link(&format!("lakar://join?server=&token={TOKEN}")), Err(Reject::MissingServer));
        assert_eq!(parse_join_link("lakar://join"), Err(Reject::MissingServer));
        assert_eq!(
            parse_join_link(&format!("lakar://join?server=wss://a.dev&token={TOKEN}&server=wss://evil.dev")),
            Err(Reject::DuplicateParam)
        );
        assert_eq!(parse_join_link(&format!("lakar://join?server=wss://a.dev&token={TOKEN}&token=x")), Err(Reject::DuplicateParam));
    }

    #[test]
    fn rejects_bad_server_scheme() {
        for server in ["ftp://a.dev", "file:///etc/passwd", "javascript:alert(1)", "lakar://join", "a.dev", "wss://"] {
            assert_eq!(parse_join_link(&link(server)), Err(Reject::BadServer), "{server}");
        }
    }

    #[test]
    fn rejects_server_with_path_query_or_fragment() {
        for server in ["wss://a.dev/room", "wss://a.dev/a/b/", "wss://a.dev/?x=1", "wss://a.dev/#x", "https://a.dev/app/"] {
            assert_eq!(parse_join_link(&link(server)), Err(Reject::BadServer), "{server}");
        }
    }

    #[test]
    fn name_is_optional_and_sanitized() {
        let base = format!("lakar://join?server=wss://a.dev&token={TOKEN}");
        assert_eq!(parse_join_link(&format!("{base}&name=Rimbun%20Kopi")).unwrap().name.as_deref(), Some("Rimbun Kopi"));
        assert_eq!(parse_join_link(&format!("{base}&name=%20%20")).unwrap().name, None);
        assert_eq!(parse_join_link(&format!("{base}&name=a%00b%0A")).unwrap().name.as_deref(), Some("ab"));
        assert_eq!(parse_join_link(&format!("{base}&name=one&name=two")).unwrap().name.as_deref(), Some("one"));
        let long = "x".repeat(MAX_NAME_CHARS + 10);
        assert_eq!(parse_join_link(&format!("{base}&name={long}")).unwrap().name.map(|n| n.len()), Some(MAX_NAME_CHARS));
    }

    #[test]
    fn rejects_server_userinfo() {
        for server in ["wss://user@a.dev", "wss://user:pass@a.dev", "https://:pass@a.dev"] {
            assert_eq!(parse_join_link(&link(server)), Err(Reject::BadServer), "{server}");
        }
    }

    #[test]
    fn rejects_weird_token_chars() {
        for token in ["a b", "a+b", "a.b", "a/b", "a%2Fb", "%00", "a&b=c", "é", "a#b", "<script>"] {
            let raw = format!("lakar://join?server=wss://a.dev&token={}", encode_component(token));
            assert_eq!(parse_join_link(&raw), Err(Reject::BadToken), "{token}");
        }
        let long = "a".repeat(MAX_TOKEN_LEN + 1);
        assert_eq!(parse_join_link(&format!("lakar://join?server=wss://a.dev&token={long}")), Err(Reject::BadToken));
        let max = "a".repeat(MAX_TOKEN_LEN);
        assert_eq!(parse_join_link(&format!("lakar://join?server=wss://a.dev&token={max}")).unwrap().token, max);
        assert_eq!(parse_join_link(&format!("lakar://join?server=wss://a.dev&token={}", "a".repeat(MAX_LINK_LEN))), Err(Reject::TooLong));
    }

    #[test]
    fn join_url_percent_encodes_hash_query() {
        let link = JoinLink { server: "wss://sync.lakar.dev:8443".into(), token: TOKEN.into(), name: None };
        assert_eq!(
            join_url("http://127.0.0.1:7466", &link),
            format!("http://127.0.0.1:7466/app/#/join?server=wss%3A%2F%2Fsync.lakar.dev%3A8443&token={TOKEN}")
        );
        assert_eq!(encode_component("a b&c=d#e/é~._-"), "a%20b%26c%3Dd%23e%2F%C3%A9~._-");
        let named = JoinLink { name: Some("Rimbun Kopi & Co".into()), ..link.clone() };
        assert_eq!(
            join_url("http://127.0.0.1:7466", &named),
            format!("http://127.0.0.1:7466/app/#/join?server=wss%3A%2F%2Fsync.lakar.dev%3A8443&token={TOKEN}&name=Rimbun%20Kopi%20%26%20Co")
        );
        // Hasilnya bisa diurai kembali (URLSearchParams viewer) ke nilai yang sama.
        let url = Url::parse(&join_url("http://127.0.0.1:7466", &link).replacen("#/join", "join", 1)).unwrap();
        let pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        assert_eq!(pairs, vec![("server".into(), link.server.clone()), ("token".into(), link.token.clone())]);
    }

    #[test]
    fn viewer_url_matches_current_daemon_only() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(is_viewer_url(&u("http://127.0.0.1:7466/app/"), 7466));
        assert!(is_viewer_url(&u("http://127.0.0.1:7466/app/#/d/x"), 7466));
        assert!(!is_viewer_url(&u("http://127.0.0.1:7466/app/"), 51000));
        assert!(!is_viewer_url(&u("http://127.0.0.1:7466/app/"), 0));
        assert!(!is_viewer_url(&u("tauri://localhost/index.html"), 7466));
        assert!(!is_viewer_url(&u("http://tauri.localhost/index.html"), 7466));
        assert!(!is_viewer_url(&u("http://localhost:7466/app/"), 7466));
    }

    #[test]
    fn queue_waits_for_viewer_then_flushes_once() {
        let u = |s: &str| Url::parse(s).unwrap();
        let a = JoinLink { server: "wss://a.dev".into(), token: "a".into(), name: None };
        let b = JoinLink { server: "wss://b.dev".into(), token: "b".into(), name: None };
        let mut q = JoinQueue::default();
        // Cold start: layar mulai tampil → antre; undangan terbaru menang.
        assert_eq!(q.page_load(&u("tauri://localhost/index.html"), true, 0), None);
        assert_eq!(q.offer(a, false), None);
        assert_eq!(q.offer(b.clone(), true), None);
        // Viewer mulai dimuat: tunggu selesai, lalu buka sekali.
        assert_eq!(q.page_load(&u("http://127.0.0.1:7466/app/"), false, 7466), None);
        assert_eq!(q.page_load(&u("http://127.0.0.1:7466/app/"), true, 7466), Some(b.clone()));
        assert_eq!(q.page_load(&u("http://127.0.0.1:7466/app/#/join"), true, 7466), None);
        // Viewer tampil + lakard siap → langsung.
        assert_eq!(q.offer(b.clone(), true), Some(b.clone()));
        // Viewer tampil tetapi lakard berhenti → antre sampai viewer dimuat lagi (port bisa berubah).
        assert_eq!(q.offer(b.clone(), false), None);
        assert_eq!(q.page_load(&u("tauri://localhost/index.html"), true, 7466), None);
        assert_eq!(q.offer(b.clone(), true), None);
        assert_eq!(q.page_load(&u("http://127.0.0.1:51000/app/"), true, 51000), Some(b));
    }
}
