pub mod cf;
pub mod client;
pub mod commands;
pub mod dl_worker;
pub mod downloads;
pub mod error;
pub mod events;
pub mod fairy;
pub mod firebase;
pub mod folder_dialog;
pub mod fourhd;
pub mod gist;
pub mod hdr;
pub mod history;
pub mod net;
pub mod parsers;
pub mod selftest;
pub mod store;
pub mod sync_router;
pub mod videoproto;
pub mod ytcatalog;

use commands::{AppState, MiniState, UpdateInner, UpdateState};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

/// WebView2 flags: Tauri's defaults plus autoplay without a gesture (next episode starts by itself).
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// Debug builds also open a CDP port so the page can be inspected / scripted from outside.
pub fn browser_args() -> String {
    if cfg!(debug_assertions) {
        format!("{BROWSER_ARGS} --remote-debugging-port=9222")
    } else {
        BROWSER_ARGS.to_string()
    }
}

#[cfg(windows)]
fn attach_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}
#[cfg(not(windows))]
fn attach_console() {}

pub fn run() {
    let selftest = std::env::args().any(|a| a == "--selftest");
    if selftest {
        attach_console();
    }

    let net = net::Net::new();
    let net_for_proto = net.clone();

    let mut builder = tauri::Builder::default();
    if !selftest {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }

    #[cfg(not(test))]
    {
        builder = builder.plugin(folder_dialog::init());
    }

    let app = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let key = match shortcut.key {
                        Code::MediaPlayPause => "playpause",
                        Code::MediaTrackNext => "next",
                        Code::MediaTrackPrevious => "prev",
                        _ => return,
                    };
                    let _ = app.emit("mediakey", key);
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(videoproto::SCHEME, move |ctx, request, responder| {
            let net = net_for_proto.clone();
            // downloaded episodes are served from disk before any network request
            let dl_store = ctx.app_handle().try_state::<AppState>().map(|s| s.dl.store.clone());
            tauri::async_runtime::spawn(async move {
                let range = request.headers().get("range").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
                let r = videoproto::handle_with(&net, dl_store.as_deref(), request.method().as_str(), request.uri().path(), request.uri().query(), range.as_deref()).await;
                let mut b = tauri::http::Response::builder().status(r.status);
                for (k, v) in &r.headers {
                    b = b.header(*k, v.as_str());
                }
                let resp = b.body(r.body).unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                responder.respond(resp);
            });
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let mut dir = app.path().app_data_dir()?;
            // emulator runs keep their own history / events next to the real ones, never in them
            if firebase::config::emulator().is_some() {
                dir = dir.join("emulator");
            }
            std::fs::create_dir_all(&dir).ok();

            let yt = Arc::new(ytcatalog::YtCatalog::new(Some(dir.join("youtube.json"))));
            let hd = Arc::new(fourhd::HdCatalog::new(Some(dir.join("4hd.json"))));
            let hdr = Arc::new(hdr::HdrCatalog::new(Some(dir.join("hdr.json"))));
            let fa = Arc::new(fairy::FairyCatalog::new(Some(dir.join("fairy.json"))));
            let client = client::Client::new(net.clone(), yt.clone(), hd.clone(), hdr.clone(), fa.clone());
            client.set_cf(cf::make(handle.clone(), net.clone()));
            let store = Arc::new(store::HistoryStore::new(dir.join("history.json")));
            let secrets: Arc<dyn store::Secrets> = Arc::new(store::KeyringSecrets::new());
            let gist = gist::GistSync::new(store.clone(), secrets.clone(), net.client.clone());
            // Firebase sync (after a Google sign-in) and the router that picks it or the gist
            let rest: Arc<dyn firebase::rest::Rest> = Arc::new(firebase::rest::HttpRest::new());
            let fb_auth = firebase::auth::FirebaseAuth::new(rest.clone(), secrets.clone(), gist::sync_disabled_by_env());
            let fb = firebase::history::FirebaseSync::new(store.clone(), fb_auth.clone(), rest.clone());
            let router = sync_router::SyncRouter::new(gist.clone(), fb.clone(), fb_auth.clone());

            // stats log: local JSONL + its own secret gist (same token, separate mutex) + AniList genre cache
            let events = Arc::new(events::EventStore::new(&dir));
            let events_sync = events::EventsSync::new(
                events.clone(),
                secrets.clone(),
                Arc::new(gist::HttpTransport::new(net.client.clone(), gist::API.to_string())),
            );
            let fb_events = firebase::events::FirebaseEvents::new(events.clone(), fb_auth.clone(), rest.clone());
            let migration = firebase::migration::MigrationRunner::new(Arc::new(firebase::migration::Migration {
                secrets: secrets.clone(),
                gist: Arc::new(firebase::migration::RealGist { gist: gist.clone(), events: events_sync.clone() }),
                fb_history: fb.clone(),
                fb_events: fb_events.clone(),
                auth: fb_auth.clone(),
                rest: rest.clone(),
                store: store.clone(),
                events: events.clone(),
                now: firebase::real_clock(),
            }));
            let genres = Arc::new(events::Genres::new(
                dir.join("genres-cache.json"),
                Arc::new(events::HttpAni::new(net.client.clone())),
                std::time::Duration::from_millis(700),
            ));

            // offline downloads: files + worker + auto prefetch (never touches the gist)
            let dl = {
                let h = handle.clone();
                let emit: dl_worker::Emit = Arc::new(move |name, v| {
                    let _ = h.emit(name, v);
                });
                dl_worker::DlManager::new(
                    app.path().app_local_data_dir()?.join("downloads"),
                    dir.join("downloads-settings.json"),
                    net.clone(),
                    client.clone(),
                    store.clone(),
                    emit,
                )
            };

            // history changes -> UI event + (throttled / immediate) push through the router + download re-plan
            {
                let h = handle.clone();
                let r = router.clone();
                let d = dl.clone();
                store.set_listener(Arc::new(move |hist, push| {
                    let _ = h.emit("history", hist);
                    d.on_history(hist);
                    if let Some(now) = push {
                        r.schedule_push(now);
                    }
                }));
            }
            {
                let h = handle.clone();
                router.set_listener(Arc::new(move |s| {
                    let _ = h.emit("sync", s);
                }));
            }

            app.manage(AppState {
                net: net.clone(),
                client: client.clone(),
                yt: yt.clone(),
                hd: hd.clone(),
                fa: fa.clone(),
                store: store.clone(),
                settings: store::SettingsStore::new(dir.join("settings.json")),
                gist: gist.clone(),
                router: router.clone(),
                fb_auth: fb_auth.clone(),
                secrets: secrets.clone(),
                fb_migration: migration,
                fb_login: Mutex::new(None),
                events: events.clone(),
                events_sync: events_sync.clone(),
                fb_events: fb_events.clone(),
                genres: genres.clone(),
                dl: dl.clone(),
                update: Mutex::new(UpdateInner {
                    state: UpdateState::Idle,
                    pending: None,
                    bytes: None,
                    failed: commands::update_marker_check(&handle),
                }),
                mini: Mutex::new(MiniState::default()),
            });

            // refresh the catalogs in the background
            {
                let (yt, hd, hdr, fa, net) = (yt.clone(), hd.clone(), hdr.clone(), fa.clone(), net.clone());
                tauri::async_runtime::spawn(async move {
                    yt.refresh(&net).await;
                    hd.refresh(&net).await;
                    hdr.refresh(&net).await;
                    fa.refresh(&net).await;
                });
            }
            // history: pull now, then keep current while the window is on screen (gist poll or Firebase stream)
            if !selftest {
                let (router, h) = (router.clone(), handle.clone());
                tauri::async_runtime::spawn(router.run_background(move || {
                    h.get_webview_window("main").and_then(|w| w.is_minimized().ok()).unwrap_or(false)
                }));
            }
            // events: pull what the other devices logged (and push ours), best effort
            if !selftest {
                let (es, fe, r) = (events_sync.clone(), fb_events.clone(), router.clone());
                tauri::async_runtime::spawn(async move {
                    if r.using_firebase() {
                        fe.pull_if_stale().await;
                        fe.push().await;
                    } else if let Err(e) = es.sync().await {
                        eprintln!("[events] start sync failed: {e}");
                    }
                });
            }

            if !selftest {
                dl.start();
            }

            if selftest {
                tauri::async_runtime::spawn(async move {
                    let code = selftest::run(handle, client, yt, net).await;
                    std::process::exit(code);
                });
                return Ok(());
            }

            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Anime Seven")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .theme(Some(Theme::Dark))
                .decorations(true)
                .additional_browser_args(&browser_args())
                // lock the YouTube embed to its sharpest quality (its own pick follows player size/bandwidth)
                .initialization_script_for_all_frames(include_str!("yt_quality.js"))
                .build()?;

            // media keys (best effort: another app may own them)
            for code in [Code::MediaPlayPause, Code::MediaTrackNext, Code::MediaTrackPrevious] {
                let _ = app.global_shortcut().register(Shortcut::new(None, code));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let app = window.app_handle();
            match event {
                WindowEvent::Resized(_) => {
                    // "minimize to mini player"
                    if window.is_minimized().unwrap_or(false) {
                        let st = app.state::<AppState>();
                        let active = st.mini.lock().unwrap().active;
                        if !active && st.settings.get().mini_on_minimize {
                            let _ = window.unminimize();
                            commands::set_mini(app, true);
                        }
                    }
                }
                // back at the PC: show what the phone did right away
                WindowEvent::Focused(true) => {
                    let r = app.state::<AppState>().router.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = r.pull().await;
                    });
                }
                WindowEvent::CloseRequested { .. } => {
                    // best effort: push the history and the events log before the process goes (3 s at most)
                    {
                        let st = app.state::<AppState>();
                        let (hist, ev) = (st.router.is_dirty(), st.events.is_dirty());
                        if hist || ev {
                            let (r, es, fe) = (st.router.clone(), st.events_sync.clone(), st.fb_events.clone());
                            let both = async move {
                                tokio::join!(
                                    async { if hist { let _ = r.push().await; } },
                                    async {
                                        if ev {
                                            if r.using_firebase() { fe.push().await; } else { let _ = es.sync().await; }
                                        }
                                    }
                                )
                            };
                            let _ = tauri::async_runtime::block_on(async move { tokio::time::timeout(std::time::Duration::from_secs(3), both).await });
                        }
                    }
                    // leave mini mode first so window-state saves the normal bounds
                    if app.state::<AppState>().mini.lock().unwrap().active {
                        commands::set_mini(app, false);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::home,
            commands::series,
            commands::search,
            commands::yt_catalog,
            commands::hd_catalog,
            commands::fairy_catalog,
            commands::video,
            commands::video_4hd,
            commands::video_hdr,
            commands::video_fairy,
            commands::history_get,
            commands::history_progress,
            commands::history_mark_watched,
            commands::history_set_skip,
            commands::history_remove,
            commands::sync_connect,
            commands::sync_disconnect,
            commands::sync_pull,
            commands::sync_state,
            commands::fb_info,
            commands::fb_login_start,
            commands::fb_login_wait,
            commands::fb_login_cancel,
            commands::fb_login_test,
            commands::fb_migrate,
            commands::fb_sign_out,
            commands::settings_get,
            commands::settings_set,
            commands::update_check,
            commands::update_install,
            commands::update_state,
            commands::update_failed,
            commands::app_version,
            commands::win_pin,
            commands::win_fullscreen,
            commands::win_mini,
            commands::cf_report,
            commands::dl_list,
            commands::dl_enqueue,
            commands::dl_pause,
            commands::dl_resume,
            commands::dl_cancel,
            commands::dl_remove,
            commands::dl_remove_series,
            commands::dl_make_auto,
            commands::dl_keep,
            commands::dl_retry,
            commands::dl_usage,
            commands::dl_settings,
            commands::dl_set_settings,
            commands::dl_move_dir,
            commands::dl_open_folder,
            commands::dl_pick_dir,
            commands::dl_offline_src,
            commands::events_append,
            commands::events_all,
            commands::events_info,
            commands::events_clear,
            commands::events_sync,
            commands::genres_cache,
            commands::genres_fetch,
            commands::export_save,
            commands::debug_log,
            commands::debug_autotest,
            commands::debug_exit,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |_app, event| {
        // --selftest has no main window: closing the Cloudflare window must not end the process
        if let tauri::RunEvent::ExitRequested { api, code: None, .. } = event {
            if selftest {
                api.prevent_exit();
            }
        }
    });
}
