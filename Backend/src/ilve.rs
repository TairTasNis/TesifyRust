use std::io::BufRead;
use std::sync::Mutex;
static UPDATE: Mutex<String> = Mutex::new(String::new());

#[tauri::command]
pub fn ilve_update() -> String {
    UPDATE.lock().unwrap().clone()
}

#[tauri::command]
pub fn ilve_show() {
    use std::io::Write;
    println!("ILVE_SHOW");
    let _ = std::io::stdout().flush();
}

pub fn authorize(product: &'static str) {
    if std::env::args().nth(1).as_deref() != Some("--ilve") || !consume(product) {
        #[cfg(windows)]
        {
            #[link(name = "user32")]
            unsafe extern "system" {
                fn MessageBoxW(
                    hwnd: isize,
                    text: *const u16,
                    caption: *const u16,
                    kind: u32,
                ) -> i32;
            }
            let text: Vec<_> =
                "Откройте приложение через Ilve Studio. Для проверки лицензии нужен интернет.\0"
                    .encode_utf16()
                    .collect();
            let title: Vec<_> = "Ilve Studio\0".encode_utf16().collect();
            unsafe {
                MessageBoxW(0, text.as_ptr(), title.as_ptr(), 48);
            }
        }
        std::process::exit(1)
    }
    std::thread::spawn(|| {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if let Some(version) = line.strip_prefix("UPDATE ") {
                *UPDATE.lock().unwrap() = version.chars().take(64).collect()
            }
        }
    });
}

fn consume(product: &str) -> bool {
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return false;
    }
    let Some((ticket, token)) = line.trim().split_once(' ') else {
        return false;
    };
    if ticket.len() != 36 || !ticket.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return false;
    }
    // Firestore atomically checks the owner, product, age, license and unused state.
    let url=format!("https://firestore.googleapis.com/v1/projects/ilvestudio/databases/(default)/documents/tickets/{ticket}?updateMask.fieldPaths=used&updateMask.fieldPaths=app&currentDocument.exists=true");
    tauri::async_runtime::block_on(async {
        reqwest::Client::new().patch(url)
          .timeout(std::time::Duration::from_secs(15))
          .bearer_auth(token)
          .json(&serde_json::json!({"fields":{"used":{"booleanValue":true},"app":{"stringValue":product}}}))
          .send().await.is_ok_and(|r|r.status().is_success())
    })
}
