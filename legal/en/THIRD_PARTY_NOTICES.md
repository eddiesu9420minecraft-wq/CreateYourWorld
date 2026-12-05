> **DRAFT — pending human review (version 0.1.0-draft)**
> This document is a draft. **It is not legal advice and it is not in effect.** It takes effect only after the Owner
> approves and publishes it, ideally after review by a lawyer.
> Licence data was compiled automatically by `tools/legal/notices.mjs` from the lockfiles and the local package caches
> and has **not been checked by hand**. Entries marked "UNKNOWN (待人工確認)" need manual verification.

# Third-Party Notices

Create Your World itself is licensed under the MIT License (see `LICENSE` in the repository root). CYW uses the
third-party components below, each under its own licence; copyright belongs to their respective authors.

Notes:

* Many MIT / BSD / Apache-2.0 licences require the full licence text and copyright notices to ship with binaries. This
  list names licences only; before shipping installers a file with the full texts must be generated (待人工確認: e.g.
  with `cargo about` or a similar tool).
* For dual-licensed packages (e.g. `MIT OR Apache-2.0`) we use one of the offered licences (待人工確認).
* The Rust list covers every package in every `Cargo.lock`; some are build-, test- or other-OS-only and are not
  necessarily in the shipped program.
* npm packages marked `dev` are build/test tools and are not shipped in the app or the Worker bundle.
* Runtime: the Microsoft Edge WebView2 Runtime on Windows is provided by Microsoft under its own terms and is not listed.

<!-- BEGIN GENERATED DEPENDENCIES (tools/legal/notices.mjs) -->

Generated from: `crates/cyw-cli/Cargo.lock`, `crates/cyw-core/Cargo.lock`, `crates/pikara-secure/Cargo.lock`, `src-tauri/Cargo.lock`, `package-lock.json`, `services/feedback/package-lock.json`.

### Rust crates (613)

| License | Crates |
|---|---|
| MIT OR Apache-2.0 | 269 |
| MIT | 126 |
| Apache-2.0 OR MIT | 62 |
| UNKNOWN (待人工確認) | 38 |
| Zlib OR Apache-2.0 OR MIT | 18 |
| Unicode-3.0 | 18 |
| MIT/Apache-2.0 | 15 |
| Unlicense OR MIT | 14 |
| MPL-2.0 | 7 |
| BSD-3-Clause | 5 |
| Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | 5 |
| Apache-2.0/MIT | 3 |
| ISC | 3 |
| MIT OR Apache-2.0 OR Zlib | 3 |
| Apache-2.0 | 3 |
| Zlib | 2 |
| Apache-2.0 OR ISC OR MIT | 2 |
| MIT OR Zlib OR Apache-2.0 | 2 |
| BSD-3-Clause OR MIT OR Apache-2.0 | 2 |
| MIT OR Apache-2.0 OR LGPL-2.1-or-later | 2 |
| Unlicense/MIT | 2 |
| 0BSD OR MIT OR Apache-2.0 | 1 |
| BSD-3-Clause AND MIT | 1 |
| BSD-3-Clause/MIT | 1 |
| Apache-2.0 AND MIT | 1 |
| CC0-1.0 OR MIT-0 OR Apache-2.0 | 1 |
| Apache-2.0 / MIT | 1 |
| Apache-2.0 AND ISC | 1 |
| Apache-2.0 OR BSL-1.0 | 1 |
| Apache-2.0 WITH LLVM-exception | 1 |
| (MIT OR Apache-2.0) AND Unicode-3.0 | 1 |
| CDLA-Permissive-2.0 | 1 |
| BSD-2-Clause OR Apache-2.0 OR MIT | 1 |

| Crate | Version | License | Lockfile(s) |
|---|---|---|---|
| adler2 | 2.0.1 | 0BSD OR MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| aes | 0.8.4 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| aho-corasick | 1.1.5 | Unlicense OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| alloc-no-stdlib | 3.0.0 | BSD-3-Clause | src-tauri |
| alloc-stdlib | 0.3.0 | BSD-3-Clause | src-tauri |
| android_system_properties | 0.1.6 | MIT OR Apache-2.0 | src-tauri |
| anstream | 1.0.0 | MIT OR Apache-2.0 | crates/cyw-cli |
| anstyle | 1.0.14 | MIT OR Apache-2.0 | crates/cyw-cli |
| anstyle-parse | 1.0.0 | MIT OR Apache-2.0 | crates/cyw-cli |
| anstyle-query | 1.1.5 | MIT OR Apache-2.0 | crates/cyw-cli |
| anstyle-wincon | 3.0.11 | MIT OR Apache-2.0 | crates/cyw-cli |
| anyhow | 1.0.105 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| arbitrary | 1.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-broadcast | 0.7.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-channel | 2.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-executor | 1.14.1 | Apache-2.0 OR MIT | src-tauri |
| async-io | 2.6.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-lock | 3.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-process | 2.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-recursion | 1.2.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-signal | 0.2.14 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-task | 4.7.1 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| async-trait | 0.1.92 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| atk | 0.18.2 | MIT | src-tauri |
| atk-sys | 0.18.2 | MIT | src-tauri |
| atomic-waker | 1.1.2 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| autocfg | 1.5.1 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| base64 | 0.21.7 | MIT OR Apache-2.0 | src-tauri |
| base64 | 0.22.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| base64 | 0.23.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| base64ct | 1.8.3 | Apache-2.0 OR MIT | crates/cyw-core |
| bit-set | 0.11.1 | Apache-2.0 OR MIT | src-tauri |
| bit-set | 0.8.0 | Apache-2.0 OR MIT | src-tauri |
| bit-vec | 0.10.2 | Apache-2.0 OR MIT | src-tauri |
| bit-vec | 0.8.0 | Apache-2.0 OR MIT | src-tauri |
| bitflags | 1.3.2 | MIT/Apache-2.0 | src-tauri |
| bitflags | 2.13.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| blake2 | 0.10.6 | MIT OR Apache-2.0 | crates/cyw-core |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| block-buffer | 0.12.1 | MIT OR Apache-2.0 | src-tauri |
| block-padding | 0.3.3 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| block2 | 0.6.2 | MIT | src-tauri |
| blocking | 1.7.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| brotli | 9.1.3 | BSD-3-Clause AND MIT | src-tauri |
| brotli-decompressor | 6.4.0 | BSD-3-Clause/MIT | src-tauri |
| bs58 | 0.5.1 | MIT/Apache-2.0 | src-tauri |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| bytemuck | 1.25.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| byteorder | 1.5.0 | Unlicense OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| bytes | 1.12.2 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| cairo-rs | 0.18.5 | MIT | src-tauri |
| cairo-sys-rs | 0.18.2 | MIT | src-tauri |
| camino | 1.2.6 | MIT OR Apache-2.0 | src-tauri |
| cargo_metadata | 0.19.2 | MIT | src-tauri |
| cargo_toml | 1.0.1 | Apache-2.0 OR MIT | src-tauri |
| cargo-platform | 0.1.9 | MIT OR Apache-2.0 | src-tauri |
| cbc | 0.1.2 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| cc | 1.12.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| cesu8 | 1.1.0 | Apache-2.0/MIT | src-tauri |
| cfb | 0.14.0 | MIT | src-tauri |
| cfg_aliases | 0.2.2 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| cfg-expr | 0.15.8 | MIT OR Apache-2.0 | src-tauri |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| chacha20 | 0.10.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| chrono | 0.4.45 | MIT OR Apache-2.0 | src-tauri |
| cipher | 0.4.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| clap | 4.6.10 | MIT OR Apache-2.0 | crates/cyw-cli |
| clap_builder | 4.6.10 | MIT OR Apache-2.0 | crates/cyw-cli |
| clap_complete | 4.6.12 | MIT OR Apache-2.0 | crates/cyw-cli |
| clap_derive | 4.6.9 | MIT OR Apache-2.0 | crates/cyw-cli |
| clap_lex | 1.1.2 | MIT OR Apache-2.0 | crates/cyw-cli |
| colorchoice | 1.0.5 | MIT OR Apache-2.0 | crates/cyw-cli |
| combine | 4.6.9 | MIT | src-tauri |
| concurrent-queue | 2.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| console | 0.15.11 | MIT | crates/cyw-cli |
| const-oid | 0.10.3 | Apache-2.0 OR MIT | src-tauri |
| const-oid | 0.9.6 | Apache-2.0 OR MIT | crates/cyw-core |
| cookie | 0.18.3 | MIT OR Apache-2.0 | src-tauri |
| core-foundation | 0.10.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| core-foundation | 0.9.4 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| core-foundation-sys | 0.8.7 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| core-graphics | 0.25.0 | MIT OR Apache-2.0 | src-tauri |
| core-graphics-types | 0.2.0 | MIT OR Apache-2.0 | src-tauri |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| cpufeatures | 0.3.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| crc32fast | 1.5.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| crossbeam-channel | 0.5.17 | MIT OR Apache-2.0 | src-tauri |
| crossbeam-utils | 0.8.23 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 | src-tauri |
| cssparser | 0.37.0 | MPL-2.0 | src-tauri |
| cssparser | 0.38.0 | MPL-2.0 | src-tauri |
| cssparser-macros | 0.7.1 | MPL-2.0 | src-tauri |
| ctor | 1.0.14 | Apache-2.0 OR MIT | src-tauri |
| curve25519-dalek | 4.1.3 | BSD-3-Clause | crates/cyw-core |
| curve25519-dalek-derive | 0.1.1 | MIT/Apache-2.0 | crates/cyw-core |
| darling | 0.24.1 | MIT | src-tauri |
| darling_core | 0.24.1 | MIT | src-tauri |
| darling_macro | 0.24.1 | MIT | src-tauri |
| dbus | 0.9.12 | Apache-2.0/MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| dbus-secret-service | 4.2.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| der | 0.7.10 | Apache-2.0 OR MIT | crates/cyw-core |
| deranged | 0.5.9 | MIT OR Apache-2.0 | src-tauri |
| derive_arbitrary | 1.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| derive_more | 2.1.1 | MIT | src-tauri |
| derive_more-impl | 2.1.1 | MIT | src-tauri |
| digest | 0.10.7 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| digest | 0.11.3 | MIT OR Apache-2.0 | src-tauri |
| dirs | 7.0.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| dirs-sys | 0.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| dispatch2 | 0.3.1 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| displaydoc | 0.2.7 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| dlopen2 | 0.8.2 | MIT | src-tauri |
| dlopen2_derive | 0.4.3 | MIT | src-tauri |
| dom_query | 0.28.0 | MIT | src-tauri |
| dom_query | 0.30.0 | MIT | src-tauri |
| dpi | 0.1.2 | Apache-2.0 AND MIT | src-tauri |
| dtoa | 1.0.11 | MIT OR Apache-2.0 | src-tauri |
| dtoa-short | 0.3.5 | MPL-2.0 | src-tauri |
| dunce | 1.0.5 | CC0-1.0 OR MIT-0 OR Apache-2.0 | src-tauri |
| dyn-clone | 1.0.20 | MIT OR Apache-2.0 | src-tauri |
| ed25519 | 2.2.3 | Apache-2.0 OR MIT | crates/cyw-core |
| ed25519-dalek | 2.2.0 | BSD-3-Clause | crates/cyw-core |
| embed_plist | 1.2.2 | MIT OR Apache-2.0 | src-tauri |
| embed-resource | 3.0.12 | MIT | src-tauri |
| encode_unicode | 1.0.0 | Apache-2.0 OR MIT | crates/cyw-cli |
| endi | 1.1.1 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| enumflags2 | 0.7.12 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| enumflags2_derive | 0.7.12 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| equivalent | 1.0.3 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| erased-serde | 0.4.11 | MIT OR Apache-2.0 | src-tauri |
| errno | 0.3.15 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| event-listener | 5.4.2 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| event-listener-strategy | 0.5.4 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| fastrand | 2.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| fdeflate | 0.3.7 | MIT OR Apache-2.0 | src-tauri |
| fiat-crypto | 0.2.9 | UNKNOWN (待人工確認) | crates/cyw-core |
| field-offset | 0.3.6 | MIT OR Apache-2.0 | src-tauri |
| filetime | 0.2.30 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| find-msvc-tools | 0.1.16 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| flate2 | 1.1.11 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| fnv | 1.0.7 | Apache-2.0 / MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| foldhash | 0.2.0 | Zlib | src-tauri |
| foreign-types | 0.5.0 | MIT/Apache-2.0 | src-tauri |
| foreign-types-macros | 0.2.4 | MIT/Apache-2.0 | src-tauri |
| foreign-types-shared | 0.3.1 | MIT/Apache-2.0 | src-tauri |
| form_urlencoded | 1.2.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| fs4 | 0.13.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| futures-channel | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-core | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-executor | 0.3.34 | MIT OR Apache-2.0 | src-tauri |
| futures-io | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-lite | 2.6.1 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| futures-macro | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-sink | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-task | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| futures-util | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| gdk | 0.18.2 | MIT | src-tauri |
| gdk-pixbuf | 0.18.5 | MIT | src-tauri |
| gdk-pixbuf-sys | 0.18.0 | MIT | src-tauri |
| gdk-sys | 0.18.2 | MIT | src-tauri |
| gdkwayland-sys | 0.18.2 | MIT | src-tauri |
| gdkx11 | 0.18.2 | MIT | src-tauri |
| gdkx11-sys | 0.18.2 | MIT | src-tauri |
| generic-array | 0.14.7 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| getrandom | 0.2.17 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| getrandom | 0.3.4 | MIT OR Apache-2.0 | src-tauri |
| getrandom | 0.4.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| gio | 0.18.4 | MIT | src-tauri |
| gio-sys | 0.18.1 | MIT | src-tauri |
| glib | 0.18.5 | MIT | src-tauri |
| glib-macros | 0.18.5 | MIT | src-tauri |
| glib-sys | 0.18.1 | MIT | src-tauri |
| glob | 0.3.4 | MIT OR Apache-2.0 | src-tauri |
| gobject-sys | 0.18.0 | MIT | src-tauri |
| gtk | 0.18.2 | MIT | src-tauri |
| gtk-sys | 0.18.2 | MIT | src-tauri |
| gtk3-macros | 0.18.2 | MIT | src-tauri |
| h2 | 0.4.21 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| hashbrown | 0.12.3 | MIT OR Apache-2.0 | src-tauri |
| hashbrown | 0.17.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| heck | 0.4.1 | MIT OR Apache-2.0 | src-tauri |
| heck | 0.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, src-tauri |
| hermit-abi | 0.5.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| hex | 0.4.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| hkdf | 0.12.4 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| hmac | 0.12.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| html5ever | 0.39.0 | MIT OR Apache-2.0 | src-tauri |
| html5ever | 0.40.1 | MIT OR Apache-2.0 | src-tauri |
| http | 1.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| http-body | 1.1.0 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| http-body-util | 0.1.5 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| httparse | 1.10.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| hybrid-array | 0.4.15 | MIT OR Apache-2.0 | src-tauri |
| hyper | 1.13.0 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| hyper-rustls | 0.27.10 | Apache-2.0 OR ISC OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| hyper-util | 0.1.21 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| iana-time-zone | 0.1.65 | MIT OR Apache-2.0 | src-tauri |
| iana-time-zone-haiku | 0.1.2 | MIT OR Apache-2.0 | src-tauri |
| ico | 0.6.0 | MIT | src-tauri |
| icu_collections | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_locale_core | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_normalizer | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_normalizer_data | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_properties | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_properties_data | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| icu_provider | 2.4.0 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| ident_case | 1.0.1 | MIT/Apache-2.0 | src-tauri |
| idna | 1.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| idna_adapter | 1.2.2 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| indexmap | 1.9.3 | Apache-2.0 OR MIT | src-tauri |
| indexmap | 2.14.2 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| indicatif | 0.17.11 | MIT | crates/cyw-cli |
| infer | 0.22.0 | MIT | src-tauri |
| inout | 0.1.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| ipnet | 2.12.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| is_terminal_polyfill | 1.70.2 | MIT OR Apache-2.0 | crates/cyw-cli |
| is-docker | 0.2.0 | MIT | src-tauri |
| is-wsl | 0.4.0 | MIT | src-tauri |
| itoa | 1.0.19 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| javascriptcore-rs | 1.1.2 | MIT | src-tauri |
| javascriptcore-rs-sys | 1.1.1 | MIT | src-tauri |
| jiff | 0.2.46 | Unlicense OR MIT | src-tauri |
| jiff | 1.0.3 | Unlicense OR MIT | src-tauri |
| jiff-core | 0.1.8 | Unlicense OR MIT | src-tauri |
| jiff-core | 1.0.2 | Unlicense OR MIT | src-tauri |
| jiff-static | 0.2.46 | Unlicense OR MIT | src-tauri |
| jiff-static | 1.0.3 | Unlicense OR MIT | src-tauri |
| jiff-tzdb | 0.1.10 | Unlicense OR MIT | src-tauri |
| jiff-tzdb | 1.0.0 | Unlicense OR MIT | src-tauri |
| jiff-tzdb-platform | 0.1.3 | Unlicense OR MIT | src-tauri |
| jiff-tzdb-platform | 1.0.0 | Unlicense OR MIT | src-tauri |
| jni | 0.21.1 | MIT/Apache-2.0 | src-tauri |
| jni-sys | 0.3.1 | MIT OR Apache-2.0 | src-tauri |
| jni-sys | 0.4.1 | MIT OR Apache-2.0 | src-tauri |
| jni-sys-macros | 0.4.1 | MIT OR Apache-2.0 | src-tauri |
| js-sys | 0.3.107 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| json-patch | 4.2.0 | MIT/Apache-2.0 | src-tauri |
| jsonptr | 0.7.1 | MIT OR Apache-2.0 | src-tauri |
| keyboard-types | 0.8.3 | MIT OR Apache-2.0 | src-tauri |
| keyring | 3.6.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| libappindicator | 0.9.0 | Apache-2.0 OR MIT | src-tauri |
| libappindicator-sys | 0.9.0 | Apache-2.0 OR MIT | src-tauri |
| libc | 0.2.191 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| libdbus-sys | 0.2.7 | Apache-2.0/MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| libloading | 0.7.4 | ISC | src-tauri |
| libredox | 0.1.25 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| link-section | 0.19.4 | Apache-2.0 OR MIT | src-tauri |
| linux-raw-sys | 0.12.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| litemap | 0.8.3 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| lock_api | 0.4.14 | MIT OR Apache-2.0 | crates/pikara-secure, src-tauri |
| log | 0.4.35 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| lru-slab | 0.1.3 | MIT OR Apache-2.0 OR Zlib | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| markup5ever | 0.39.0 | MIT OR Apache-2.0 | src-tauri |
| markup5ever | 0.40.0 | MIT OR Apache-2.0 | src-tauri |
| memchr | 2.8.3 | Unlicense OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| memoffset | 0.9.1 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| mime | 0.3.18 | MIT OR Apache-2.0 | src-tauri |
| minisign-verify | 0.2.5 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| miniz_oxide | 0.8.9 | MIT OR Zlib OR Apache-2.0 | src-tauri |
| miniz_oxide | 0.9.1 | MIT OR Zlib OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| mio | 1.2.5 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| muda | 0.20.0 | Apache-2.0 OR MIT | src-tauri |
| ndk | 0.9.0 | MIT OR Apache-2.0 | src-tauri |
| ndk-context | 0.1.1 | MIT OR Apache-2.0 | src-tauri |
| ndk-sys | 0.6.0+11769913 | MIT OR Apache-2.0 | src-tauri |
| new_debug_unreachable | 1.0.6 | MIT | src-tauri |
| nix | 0.29.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| ntapi | 0.4.3 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| num | 0.4.3 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num_enum | 0.7.6 | BSD-3-Clause OR MIT OR Apache-2.0 | src-tauri |
| num_enum_derive | 0.7.6 | BSD-3-Clause OR MIT OR Apache-2.0 | src-tauri |
| num-bigint | 0.4.8 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num-complex | 0.4.6 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num-conv | 0.2.2 | MIT OR Apache-2.0 | src-tauri |
| num-integer | 0.1.47 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num-iter | 0.1.46 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num-rational | 0.4.2 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| num-traits | 0.2.19 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| number_prefix | 0.4.0 | MIT | crates/cyw-cli |
| objc2 | 0.6.5 | MIT | src-tauri |
| objc2-app-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-cloud-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-core-data | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-core-foundation | 0.3.2 | Zlib OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| objc2-core-graphics | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-core-image | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-core-location | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-core-text | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-encode | 4.1.0 | MIT | src-tauri |
| objc2-exception-helper | 0.1.1 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-foundation | 0.3.2 | MIT | src-tauri |
| objc2-io-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| objc2-io-surface | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-quartz-core | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-ui-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-user-notifications | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| objc2-web-kit | 0.3.2 | Zlib OR Apache-2.0 OR MIT | src-tauri |
| once_cell | 1.21.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| once_cell_polyfill | 1.70.2 | MIT OR Apache-2.0 | crates/cyw-cli |
| open | 5.4.5 | MIT | src-tauri |
| option-ext | 0.2.0 | MPL-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| ordered-stream | 0.2.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| pango | 0.18.3 | MIT | src-tauri |
| pango-sys | 0.18.0 | MIT | src-tauri |
| parking | 2.2.1 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| parking_lot | 0.12.5 | MIT OR Apache-2.0 | crates/pikara-secure, src-tauri |
| parking_lot_core | 0.9.12 | MIT OR Apache-2.0 | crates/pikara-secure, src-tauri |
| percent-encoding | 2.3.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| phf | 0.13.1 | MIT | src-tauri |
| phf | 0.14.0 | MIT | src-tauri |
| phf_codegen | 0.13.1 | MIT | src-tauri |
| phf_codegen | 0.14.0 | MIT | src-tauri |
| phf_generator | 0.13.1 | MIT | src-tauri |
| phf_generator | 0.14.0 | MIT | src-tauri |
| phf_macros | 0.13.1 | MIT | src-tauri |
| phf_macros | 0.14.0 | MIT | src-tauri |
| phf_shared | 0.13.1 | MIT | src-tauri |
| phf_shared | 0.14.0 | MIT | src-tauri |
| pin-project-lite | 0.2.18 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| piper | 0.2.5 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| pkcs8 | 0.10.2 | Apache-2.0 OR MIT | crates/cyw-core |
| pkg-config | 0.3.34 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| plist | 1.10.4 | MIT | src-tauri |
| png | 0.18.1 | MIT OR Apache-2.0 | src-tauri |
| polling | 3.11.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| portable-atomic | 1.15.0 | Apache-2.0 OR MIT | crates/cyw-cli, src-tauri |
| portable-atomic-util | 0.2.8 | Apache-2.0 OR MIT | src-tauri |
| potential_utf | 0.1.6 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| powerfmt | 0.2.1 | MIT OR Apache-2.0 | src-tauri |
| ppv-lite86 | 0.2.21 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| precomputed-hash | 0.1.1 | MIT | src-tauri |
| proc-macro-crate | 1.3.1 | MIT OR Apache-2.0 | src-tauri |
| proc-macro-crate | 2.0.2 | MIT OR Apache-2.0 | src-tauri |
| proc-macro-crate | 3.5.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| proc-macro-error | 1.0.4 | MIT OR Apache-2.0 | src-tauri |
| proc-macro-error-attr | 1.0.4 | MIT OR Apache-2.0 | src-tauri |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| quick-xml | 0.42.0 | MIT | src-tauri |
| quinn | 0.11.12 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| quinn-proto | 0.11.19 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| quinn-udp | 0.5.16 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| quote | 1.0.47 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| r-efi | 5.3.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | src-tauri |
| r-efi | 6.0.0 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rand | 0.10.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rand | 0.8.8 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| rand_chacha | 0.3.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| rand_core | 0.10.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rand_core | 0.6.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| rand_pcg | 0.10.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| raw-window-handle | 0.6.2 | MIT OR Apache-2.0 OR Zlib | src-tauri |
| redox_syscall | 0.5.18 | MIT | crates/pikara-secure, src-tauri |
| redox_users | 0.5.3 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| ref-cast | 1.0.27 | MIT OR Apache-2.0 | src-tauri |
| ref-cast-impl | 1.0.27 | MIT OR Apache-2.0 | src-tauri |
| regex | 1.13.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| regex-automata | 0.4.19 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| regex-syntax | 0.8.12 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| reqwest | 0.12.28 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| reqwest | 0.13.5 | MIT OR Apache-2.0 | src-tauri |
| ring | 0.17.14 | Apache-2.0 AND ISC | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rustc_version | 0.4.1 | MIT OR Apache-2.0 | crates/cyw-core, src-tauri |
| rustc-hash | 2.1.3 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rustix | 1.1.6 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| rustls | 0.23.46 | Apache-2.0 OR ISC OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rustls-pki-types | 1.16.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rustls-webpki | 0.103.17 | ISC | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| rustversion | 1.0.23 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| ryu | 1.0.23 | Apache-2.0 OR BSL-1.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| same-file | 1.0.6 | Unlicense/MIT | src-tauri |
| schemars | 0.8.22 | MIT | src-tauri |
| schemars | 0.9.0 | MIT | src-tauri |
| schemars | 1.2.3 | MIT | src-tauri |
| schemars_derive | 0.8.22 | MIT | src-tauri |
| scopeguard | 1.2.0 | MIT OR Apache-2.0 | crates/pikara-secure, src-tauri |
| secret-service | 4.0.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| security-framework | 2.11.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| security-framework | 3.7.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| security-framework-sys | 2.17.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| selectors | 0.38.0 | MPL-2.0 | src-tauri |
| selectors | 0.41.0 | MPL-2.0 | src-tauri |
| semver | 1.0.28 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde | 1.0.229 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde_core | 1.0.229 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde_derive_internals | 0.29.1 | MIT OR Apache-2.0 | src-tauri |
| serde_json | 1.0.154 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde_repr | 0.1.21 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| serde_spanned | 0.6.9 | MIT OR Apache-2.0 | src-tauri |
| serde_spanned | 1.1.3 | MIT OR Apache-2.0 | src-tauri |
| serde_urlencoded | 0.7.1 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| serde_with | 3.25.0 | MIT OR Apache-2.0 | src-tauri |
| serde_with_macros | 3.25.0 | MIT OR Apache-2.0 | src-tauri |
| serde-untagged | 0.1.9 | MIT OR Apache-2.0 | src-tauri |
| serialize-to-javascript | 0.1.2 | MIT OR Apache-2.0 | src-tauri |
| serialize-to-javascript-impl | 0.1.2 | MIT OR Apache-2.0 | src-tauri |
| servo_arc | 0.4.3 | MIT OR Apache-2.0 | src-tauri |
| servo_arc | 0.5.0 | MIT OR Apache-2.0 | src-tauri |
| sha1 | 0.10.7 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| sha2 | 0.10.9 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| sha2 | 0.11.2 | MIT OR Apache-2.0 | src-tauri |
| shlex | 2.0.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| signal-hook-registry | 1.4.8 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| signature | 2.2.0 | Apache-2.0 OR MIT | crates/cyw-core |
| simd-adler32 | 0.3.10 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| siphasher | 1.0.4 | MIT OR Apache-2.0 | src-tauri |
| slab | 0.4.12 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| smallvec | 1.16.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| socket2 | 0.6.5 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| softbuffer | 0.4.8 | MIT OR Apache-2.0 | src-tauri |
| soup3 | 0.5.0 | MIT | src-tauri |
| soup3-sys | 0.5.0 | MIT | src-tauri |
| spki | 0.7.3 | Apache-2.0 OR MIT | crates/cyw-core |
| stable_deref_trait | 1.2.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| static_assertions | 1.1.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| static_vcruntime | 3.0.0 | MIT OR Apache-2.0 OR Zlib | src-tauri |
| string_cache | 0.11.0 | MIT OR Apache-2.0 | src-tauri |
| string_cache | 0.9.0 | MIT OR Apache-2.0 | src-tauri |
| string_cache_codegen | 0.11.2 | MIT OR Apache-2.0 | src-tauri |
| string_cache_codegen | 0.6.1 | MIT OR Apache-2.0 | src-tauri |
| strsim | 0.11.1 | MIT | crates/cyw-cli, src-tauri |
| subtle | 2.6.1 | BSD-3-Clause | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| swift-rs | 1.0.9 | MIT OR Apache-2.0 | src-tauri |
| syn | 1.0.109 | MIT OR Apache-2.0 | src-tauri |
| syn | 2.0.119 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| syn | 3.0.10 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| sync_wrapper | 1.0.2 | Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| synstructure | 0.14.0 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| sys-locale | 0.3.2 | MIT OR Apache-2.0 | crates/cyw-cli |
| sysinfo | 0.37.2 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| system-deps | 6.2.2 | MIT OR Apache-2.0 | src-tauri |
| tao | 0.37.3 | Apache-2.0 | src-tauri |
| tao-macros | 0.1.4 | MIT OR Apache-2.0 | src-tauri |
| tar | 0.4.46 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| target-lexicon | 0.12.16 | Apache-2.0 WITH LLVM-exception | src-tauri |
| tauri | 2.12.7 | Apache-2.0 OR MIT | src-tauri |
| tauri-build | 2.7.6 | Apache-2.0 OR MIT | src-tauri |
| tauri-codegen | 2.7.6 | Apache-2.0 OR MIT | src-tauri |
| tauri-macros | 2.7.6 | Apache-2.0 OR MIT | src-tauri |
| tauri-plugin | 2.7.4 | Apache-2.0 OR MIT | src-tauri |
| tauri-plugin-opener | 2.7.3 | Apache-2.0 OR MIT | src-tauri |
| tauri-runtime | 2.12.4 | Apache-2.0 OR MIT | src-tauri |
| tauri-runtime-wry | 2.12.5 | Apache-2.0 OR MIT | src-tauri |
| tauri-utils | 2.10.4 | Apache-2.0 OR MIT | src-tauri |
| tauri-winres | 0.3.7 | MIT | src-tauri |
| tempfile | 3.27.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| tendril | 0.5.1 | MIT OR Apache-2.0 | src-tauri |
| terminal_size | 0.4.4 | MIT OR Apache-2.0 | crates/cyw-cli |
| thiserror | 1.0.69 | MIT OR Apache-2.0 | src-tauri |
| thiserror | 2.0.21 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| thiserror-impl | 1.0.69 | MIT OR Apache-2.0 | src-tauri |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| time | 0.3.55 | MIT OR Apache-2.0 | src-tauri |
| time-core | 0.1.9 | MIT OR Apache-2.0 | src-tauri |
| time-macros | 0.2.32 | MIT OR Apache-2.0 | src-tauri |
| tinystr | 0.8.5 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tinyvec | 1.13.3 | Zlib OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tokio | 1.54.1 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tokio-macros | 2.7.2 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tokio-rustls | 0.26.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tokio-util | 0.7.20 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| toml | 0.8.2 | MIT OR Apache-2.0 | src-tauri |
| toml | 1.2.3+spec-1.1.0 | MIT OR Apache-2.0 | src-tauri |
| toml_datetime | 0.6.3 | MIT OR Apache-2.0 | src-tauri |
| toml_datetime | 1.1.3+spec-1.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| toml_edit | 0.19.15 | MIT OR Apache-2.0 | src-tauri |
| toml_edit | 0.20.2 | MIT OR Apache-2.0 | src-tauri |
| toml_edit | 0.25.21+spec-1.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| toml_parser | 1.1.7+spec-1.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| toml_writer | 1.2.0+spec-1.1.0 | MIT OR Apache-2.0 | src-tauri |
| tower | 0.5.3 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tower-http | 0.6.11 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tower-layer | 0.3.3 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tower-service | 0.3.3 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tracing | 0.1.44 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tracing-attributes | 0.1.31 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| tracing-core | 0.1.36 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| tray-icon | 0.25.1 | MIT OR Apache-2.0 | src-tauri |
| try-lock | 0.2.5 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| typeid | 1.0.3 | MIT OR Apache-2.0 | src-tauri |
| typenum | 1.20.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| uds_windows | 1.2.1 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| unicode-segmentation | 1.13.3 | MIT OR Apache-2.0 | src-tauri |
| unicode-width | 0.2.3 | MIT OR Apache-2.0 | crates/cyw-cli |
| untrusted | 0.9.0 | ISC | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| url | 2.5.9 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| urlpattern | 0.6.0 | MIT | src-tauri |
| utf_types | 1.0.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| utf8_iter | 1.1.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| utf8parse | 0.2.2 | Apache-2.0 OR MIT | crates/cyw-cli |
| uuid | 1.29.3 | Apache-2.0 OR MIT | src-tauri |
| version_check | 0.9.5 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| version-compare | 0.2.1 | MIT | src-tauri |
| vswhom | 0.1.0 | MIT | src-tauri |
| vswhom-sys | 0.1.3 | MIT | src-tauri |
| walkdir | 2.5.1 | Unlicense/MIT | src-tauri |
| want | 0.3.2 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasi | 0.11.1+wasi-snapshot-preview1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasip2 | 1.0.4+wasi-0.2.12 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | src-tauri |
| wasm-bindgen | 0.2.130 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-bindgen-futures | 0.4.80 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-bindgen-macro | 0.2.130 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-bindgen-macro-support | 0.2.130 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-bindgen-shared | 0.2.130 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-streams | 0.4.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wasm-streams | 0.5.0 | MIT OR Apache-2.0 | src-tauri |
| web_atoms | 0.2.6 | MIT OR Apache-2.0 | src-tauri |
| web_atoms | 0.3.0 | MIT OR Apache-2.0 | src-tauri |
| web-sys | 0.3.107 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| web-time | 1.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| webkit2gtk | 2.0.2 | MIT | src-tauri |
| webkit2gtk-sys | 2.0.2 | MIT | src-tauri |
| webpki-roots | 1.0.12 | CDLA-Permissive-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| webview2-com | 0.39.1 | MIT | src-tauri |
| webview2-com-macros | 0.8.1 | MIT | src-tauri |
| webview2-com-sys | 0.39.1 | MIT | src-tauri |
| winapi | 0.3.9 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| winapi-i686-pc-windows-gnu | 0.4.0 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| winapi-util | 0.1.11 | Unlicense OR MIT | src-tauri |
| winapi-x86_64-pc-windows-gnu | 0.4.0 | MIT/Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| window-vibrancy | 0.8.1 | Apache-2.0 OR MIT | src-tauri |
| windows | 0.61.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows | 0.62.2 | MIT OR Apache-2.0 | src-tauri |
| windows_aarch64_gnullvm | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_aarch64_gnullvm | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_aarch64_gnullvm | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_aarch64_msvc | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_aarch64_msvc | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_aarch64_msvc | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_i686_gnu | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_i686_gnu | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_i686_gnu | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_i686_gnullvm | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_i686_gnullvm | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_i686_msvc | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_i686_msvc | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_i686_msvc | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_x86_64_gnu | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_x86_64_gnu | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_x86_64_gnu | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_x86_64_gnullvm | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_x86_64_gnullvm | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_x86_64_gnullvm | 0.53.1 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows_x86_64_msvc | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows_x86_64_msvc | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows_x86_64_msvc | 0.53.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-collections | 0.2.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-collections | 0.3.2 | MIT OR Apache-2.0 | src-tauri |
| windows-core | 0.61.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-core | 0.62.2 | MIT OR Apache-2.0 | src-tauri |
| windows-future | 0.2.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-future | 0.3.2 | MIT OR Apache-2.0 | src-tauri |
| windows-implement | 0.60.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-interface | 0.59.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-link | 0.1.3 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-link | 0.2.1 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows-numerics | 0.2.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-numerics | 0.3.1 | MIT OR Apache-2.0 | src-tauri |
| windows-result | 0.3.4 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-result | 0.4.1 | MIT OR Apache-2.0 | src-tauri |
| windows-strings | 0.4.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-strings | 0.5.1 | MIT OR Apache-2.0 | src-tauri |
| windows-sys | 0.45.0 | MIT OR Apache-2.0 | src-tauri |
| windows-sys | 0.52.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows-sys | 0.59.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-sys | 0.60.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows-targets | 0.42.2 | MIT OR Apache-2.0 | src-tauri |
| windows-targets | 0.52.6 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| windows-targets | 0.53.5 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-threading | 0.1.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| windows-threading | 0.2.1 | MIT OR Apache-2.0 | src-tauri |
| windows-version | 0.1.7 | MIT OR Apache-2.0 | src-tauri |
| winnow | 0.5.40 | MIT | src-tauri |
| winnow | 1.0.5 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| winreg | 0.56.0 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| wit-bindgen | 0.57.1 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | src-tauri |
| writeable | 0.6.4 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| wry | 0.57.4 | Apache-2.0 OR MIT | src-tauri |
| x11 | 2.21.0 | MIT | src-tauri |
| x11-dl | 2.21.0 | MIT | src-tauri |
| xattr | 1.7.0 | MIT OR Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| xdg-home | 1.3.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| yoke | 0.8.4 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| yoke-derive | 0.8.4 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zbus | 4.4.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zbus | 5.19.0 | MIT | src-tauri |
| zbus_macros | 4.4.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zbus_macros | 5.19.0 | MIT | src-tauri |
| zbus_names | 3.0.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zbus_names | 4.3.5 | MIT | src-tauri |
| zcheapstr | 1.4.0 | MIT | src-tauri |
| zerocopy | 0.8.66 | BSD-2-Clause OR Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| zerocopy-derive | 0.8.66 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zerofrom | 0.1.8 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zerofrom-derive | 0.1.8 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zeroize | 1.9.2 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zeroize_derive | 1.5.0 | Apache-2.0 OR MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| zerotrie | 0.2.5 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zerovec | 0.11.9 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zerovec-derive | 0.11.7 | Unicode-3.0 | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zip | 2.6.1 | MIT | crates/cyw-cli, crates/cyw-core, src-tauri |
| zlib-rs | 0.6.9 | Zlib | crates/cyw-cli, crates/cyw-core, src-tauri |
| zmij | 1.0.23 | MIT | crates/cyw-cli, crates/cyw-core, crates/pikara-secure, src-tauri |
| zopfli | 0.8.4 | Apache-2.0 | crates/cyw-cli, crates/cyw-core, src-tauri |
| zvariant | 4.2.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zvariant | 5.15.1 | MIT | src-tauri |
| zvariant_derive | 4.2.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zvariant_derive | 5.15.1 | MIT | src-tauri |
| zvariant_utils | 2.1.0 | UNKNOWN (待人工確認) | crates/cyw-cli, crates/cyw-core, src-tauri |
| zvariant_utils | 4.2.0 | MIT | src-tauri |

### npm packages from `package-lock.json` (134)

`dev` = build/test tool, not shipped in the app or Worker bundle.

| License | Packages |
|---|---|
| MIT | 110 |
| Apache-2.0 OR MIT | 13 |
| ISC | 5 |
| Apache-2.0 | 2 |
| OFL-1.1 | 1 |
| CC-BY-4.0 | 1 |
| BSD-3-Clause | 1 |
| 0BSD | 1 |

| Package | Version | License | Scope |
|---|---|---|---|
| @babel/code-frame | 7.29.7 | MIT | dev |
| @babel/compat-data | 7.29.7 | MIT | dev |
| @babel/core | 7.29.13 | MIT | dev |
| @babel/generator | 7.29.15 | MIT | dev |
| @babel/helper-compilation-targets | 7.29.13 | MIT | dev |
| @babel/helper-globals | 7.29.7 | MIT | dev |
| @babel/helper-module-imports | 7.29.7 | MIT | dev |
| @babel/helper-module-transforms | 7.29.14 | MIT | dev |
| @babel/helper-plugin-utils | 7.29.7 | MIT | dev |
| @babel/helper-string-parser | 7.29.15 | MIT | dev |
| @babel/helper-validator-identifier | 7.29.7 | MIT | dev |
| @babel/helper-validator-option | 7.29.7 | MIT | dev |
| @babel/helpers | 7.29.15 | MIT | dev |
| @babel/parser | 7.29.15 | MIT | dev |
| @babel/plugin-transform-react-jsx-self | 7.29.7 | MIT | dev |
| @babel/plugin-transform-react-jsx-source | 7.29.7 | MIT | dev |
| @babel/template | 7.29.7 | MIT | dev |
| @babel/traverse | 7.29.15 | MIT | dev |
| @babel/types | 7.29.15 | MIT | dev |
| @esbuild/aix-ppc64 | 0.21.5 | MIT | dev, optional |
| @esbuild/android-arm | 0.21.5 | MIT | dev, optional |
| @esbuild/android-arm64 | 0.21.5 | MIT | dev, optional |
| @esbuild/android-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/darwin-arm64 | 0.21.5 | MIT | dev, optional |
| @esbuild/darwin-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/freebsd-arm64 | 0.21.5 | MIT | dev, optional |
| @esbuild/freebsd-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-arm | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-arm64 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-ia32 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-loong64 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-mips64el | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-ppc64 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-riscv64 | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-s390x | 0.21.5 | MIT | dev, optional |
| @esbuild/linux-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/netbsd-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/openbsd-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/sunos-x64 | 0.21.5 | MIT | dev, optional |
| @esbuild/win32-arm64 | 0.21.5 | MIT | dev, optional |
| @esbuild/win32-ia32 | 0.21.5 | MIT | dev, optional |
| @esbuild/win32-x64 | 0.21.5 | MIT | dev, optional |
| @fontsource/noto-sans-tc | 5.3.1 | OFL-1.1 | runtime |
| @jridgewell/gen-mapping | 0.3.13 | MIT | dev |
| @jridgewell/remapping | 2.3.5 | MIT | dev |
| @jridgewell/resolve-uri | 3.1.3 | MIT | dev |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | dev |
| @jridgewell/trace-mapping | 0.3.31 | MIT | dev |
| @rolldown/pluginutils | 1.0.0-beta.27 | MIT | dev |
| @rollup/rollup-android-arm-eabi | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-android-arm64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-android-x64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-darwin-arm64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-darwin-x64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-freebsd-arm64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-freebsd-x64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-arm-gnueabihf | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-arm-musleabihf | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-arm64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-arm64-musl | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-loong64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-loong64-musl | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-ppc64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-ppc64-musl | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-riscv64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-riscv64-musl | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-s390x-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-x64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-linux-x64-musl | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-openbsd-x64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-openharmony-arm64 | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-win32-arm64-msvc | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-win32-ia32-msvc | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-win32-x64-gnu | 4.68.8 | MIT | dev, optional |
| @rollup/rollup-win32-x64-msvc | 4.68.8 | MIT | dev, optional |
| @tauri-apps/api | 2.12.5 | Apache-2.0 OR MIT | runtime |
| @tauri-apps/cli | 2.12.6 | Apache-2.0 OR MIT | dev |
| @tauri-apps/cli-darwin-arm64 | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-darwin-x64 | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-arm-gnueabihf | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-arm64-gnu | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-arm64-musl | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-riscv64-gnu | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-x64-gnu | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-linux-x64-musl | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-win32-arm64-msvc | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-win32-ia32-msvc | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @tauri-apps/cli-win32-x64-msvc | 2.12.6 | Apache-2.0 OR MIT | dev, optional |
| @types/babel__core | 7.20.5 | MIT | dev |
| @types/babel__generator | 7.27.0 | MIT | dev |
| @types/babel__template | 7.4.4 | MIT | dev |
| @types/babel__traverse | 7.28.0 | MIT | dev |
| @types/estree | 1.0.11 | MIT | dev |
| @types/prop-types | 15.7.15 | MIT | dev |
| @types/react | 18.3.32 | MIT | dev |
| @types/react-dom | 18.3.7 | MIT | dev |
| @vitejs/plugin-react | 4.7.0 | MIT | dev |
| baseline-browser-mapping | 2.11.40 | Apache-2.0 | dev |
| browserslist | 4.29.6 | MIT | dev |
| caniuse-lite | 1.0.30001828 | CC-BY-4.0 | dev |
| convert-source-map | 2.0.0 | MIT | dev |
| csstype | 3.2.4 | MIT | dev |
| debug | 4.4.3 | MIT | dev |
| electron-to-chromium | 1.5.495 | ISC | dev |
| esbuild | 0.21.5 | MIT | dev |
| escalade | 3.2.0 | MIT | dev |
| framer-motion | 12.43.0 | MIT | runtime |
| fsevents | 2.3.3 | MIT | dev, optional |
| gensync | 1.0.0-beta.2 | MIT | dev |
| js-tokens | 4.0.0 | MIT | runtime |
| jsesc | 3.1.0 | MIT | dev |
| json5 | 2.2.3 | MIT | dev |
| loose-envify | 1.4.0 | MIT | runtime |
| lru-cache | 5.1.1 | ISC | dev |
| motion | 12.43.0 | MIT | runtime |
| motion-dom | 12.43.0 | MIT | runtime |
| motion-utils | 12.39.0 | MIT | runtime |
| ms | 2.1.3 | MIT | dev |
| nanoid | 3.3.20 | MIT | dev |
| node-releases | 2.0.66 | MIT | dev |
| picocolors | 1.1.1 | ISC | dev |
| postcss | 8.5.33 | MIT | dev |
| react | 18.3.1 | MIT | runtime |
| react-dom | 18.3.1 | MIT | runtime |
| react-refresh | 0.17.0 | MIT | dev |
| rollup | 4.68.8 | MIT | dev |
| scheduler | 0.23.2 | MIT | runtime |
| semver | 6.3.2 | ISC | dev |
| source-map-js | 1.2.4 | BSD-3-Clause | dev |
| tslib | 2.9.1 | 0BSD | runtime |
| typescript | 5.9.3 | Apache-2.0 | dev |
| update-browserslist-db | 1.4.0 | MIT | dev |
| vite | 5.4.21 | MIT | dev |
| yallist | 3.1.1 | ISC | dev |

### npm packages from `services/feedback/package-lock.json` (166)

`dev` = build/test tool, not shipped in the app or Worker bundle.

| License | Packages |
|---|---|
| MIT | 108 |
| Apache-2.0 | 22 |
| MPL-2.0 | 12 |
| LGPL-3.0-or-later | 10 |
| MIT OR Apache-2.0 | 4 |
| Apache-2.0 AND LGPL-3.0-or-later | 3 |
| ISC | 3 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 |
| CC0-1.0 | 1 |
| BSD-3-Clause | 1 |
| 0BSD | 1 |

| Package | Version | License | Scope |
|---|---|---|---|
| @cloudflare/kv-asset-handler | 0.5.0 | MIT OR Apache-2.0 | dev |
| @cloudflare/unenv-preset | 2.16.1 | MIT OR Apache-2.0 | dev |
| @cloudflare/vitest-pool-workers | 0.23.0 | MIT | dev |
| @cloudflare/workerd-darwin-64 | 1.20260815.1 | Apache-2.0 | dev, optional |
| @cloudflare/workerd-darwin-arm64 | 1.20260815.1 | Apache-2.0 | dev, optional |
| @cloudflare/workerd-linux-64 | 1.20260815.1 | Apache-2.0 | dev, optional |
| @cloudflare/workerd-linux-arm64 | 1.20260815.1 | Apache-2.0 | dev, optional |
| @cloudflare/workerd-windows-64 | 1.20260815.1 | Apache-2.0 | dev, optional |
| @cloudflare/workers-types | 5.20260831.1 | MIT OR Apache-2.0 | dev |
| @cspotcode/source-map-support | 0.8.1 | MIT | dev |
| @emnapi/runtime | 1.11.3 | MIT | dev, optional |
| @esbuild/aix-ppc64 | 0.28.1 | MIT | dev, optional |
| @esbuild/android-arm | 0.28.1 | MIT | dev, optional |
| @esbuild/android-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/android-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/darwin-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/darwin-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/freebsd-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/freebsd-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-arm | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-ia32 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-loong64 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-mips64el | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-ppc64 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-riscv64 | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-s390x | 0.28.1 | MIT | dev, optional |
| @esbuild/linux-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/netbsd-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/netbsd-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/openbsd-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/openbsd-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/openharmony-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/sunos-x64 | 0.28.1 | MIT | dev, optional |
| @esbuild/win32-arm64 | 0.28.1 | MIT | dev, optional |
| @esbuild/win32-ia32 | 0.28.1 | MIT | dev, optional |
| @esbuild/win32-x64 | 0.28.1 | MIT | dev, optional |
| @img/colour | 1.1.0 | MIT | dev |
| @img/sharp-darwin-arm64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-darwin-x64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-freebsd-wasm32 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-libvips-darwin-arm64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-darwin-x64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-arm | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-arm64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-ppc64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-riscv64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-s390x | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linux-x64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.1 | LGPL-3.0-or-later | dev, optional |
| @img/sharp-linux-arm | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linux-arm64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linux-ppc64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linux-riscv64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linux-s390x | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linux-x64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linuxmusl-arm64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-linuxmusl-x64 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-wasm32 | 0.35.2 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | dev, optional |
| @img/sharp-webcontainers-wasm32 | 0.35.2 | Apache-2.0 | dev, optional |
| @img/sharp-win32-arm64 | 0.35.2 | Apache-2.0 AND LGPL-3.0-or-later | dev, optional |
| @img/sharp-win32-ia32 | 0.35.2 | Apache-2.0 AND LGPL-3.0-or-later | dev, optional |
| @img/sharp-win32-x64 | 0.35.2 | Apache-2.0 AND LGPL-3.0-or-later | dev, optional |
| @jridgewell/resolve-uri | 3.1.3 | MIT | dev |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | dev |
| @jridgewell/trace-mapping | 0.3.9 | MIT | dev |
| @noble/hashes | 2.4.0 | MIT | runtime |
| @oxc-project/types | 0.160.0 | MIT | dev |
| @poppinss/colors | 4.1.6 | MIT | dev |
| @poppinss/dumper | 0.6.5 | MIT | dev |
| @poppinss/exception | 1.2.3 | MIT | dev |
| @rolldown/binding-android-arm-eabi | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-android-arm64 | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-darwin-arm64 | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-darwin-x64 | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-freebsd-x64 | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-arm-gnueabihf | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-arm64-gnu | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-arm64-musl | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-ppc64-gnu | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-s390x-gnu | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-x64-gnu | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-linux-x64-musl | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-openharmony-arm64 | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-wasm32-wasi | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-win32-arm64-msvc | 1.3.4 | MIT | dev, optional |
| @rolldown/binding-win32-x64-msvc | 1.3.4 | MIT | dev, optional |
| @rolldown/pluginutils | 1.1.1 | MIT | dev |
| @sindresorhus/is | 7.2.0 | MIT | dev |
| @speed-highlight/core | 1.2.24 | CC0-1.0 | dev |
| @standard-schema/spec | 1.1.0 | MIT | dev |
| @types/chai | 5.2.3 | MIT | dev |
| @types/deep-eql | 4.0.2 | MIT | dev |
| @types/estree | 1.0.11 | MIT | dev |
| @types/node | 24.10.1 | MIT | dev |
| @vitest/expect | 4.1.12 | MIT | dev |
| @vitest/mocker | 4.1.12 | MIT | dev |
| @vitest/pretty-format | 4.1.12 | MIT | dev |
| @vitest/runner | 4.1.12 | MIT | dev |
| @vitest/snapshot | 4.1.12 | MIT | dev |
| @vitest/spy | 4.1.12 | MIT | dev |
| @vitest/utils | 4.1.12 | MIT | dev |
| assertion-error | 2.0.1 | MIT | dev |
| blake3-wasm | 2.1.5 | MIT | dev |
| chai | 6.3.0 | MIT | dev |
| cjs-module-lexer | 1.2.3 | MIT | dev |
| convert-source-map | 2.0.0 | MIT | dev |
| cookie | 1.1.1 | MIT | dev |
| detect-libc | 2.1.2 | Apache-2.0 | dev |
| error-stack-parser-es | 1.0.5 | MIT | dev |
| es-module-lexer | 2.3.2 | MIT | dev |
| esbuild | 0.28.1 | MIT | dev |
| estree-walker | 3.0.3 | MIT | dev |
| expect-type | 1.4.0 | Apache-2.0 | dev |
| fdir | 6.5.0 | MIT | dev |
| fsevents | 2.3.3 | MIT | dev, optional |
| kleur | 4.1.5 | MIT | dev |
| lightningcss | 1.33.0 | MPL-2.0 | dev |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 | dev, optional |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 | dev, optional |
| magic-string | 0.30.21 | MIT | dev |
| miniflare | 5.20260815.0-alpha | MIT | dev |
| nanoid | 3.3.20 | MIT | dev |
| napi-windows-process-start-time | 0.1.0 | MIT | dev, optional |
| obug | 2.2.1 | MIT | dev |
| path-to-regexp | 6.3.0 | MIT | dev |
| pathe | 2.0.3 | MIT | dev |
| picocolors | 1.1.1 | ISC | dev |
| picomatch | 4.0.7 | MIT | dev |
| postcss | 8.5.34 | MIT | dev |
| rolldown | 1.3.4 | MIT | dev |
| semver | 7.8.6 | ISC | dev |
| sharp | 0.35.2 | Apache-2.0 | dev |
| siginfo | 2.0.0 | ISC | dev |
| source-map-js | 1.2.4 | BSD-3-Clause | dev |
| stackback | 0.0.2 | MIT | dev |
| std-env | 4.3.0 | MIT | dev |
| supports-color | 10.2.2 | MIT | dev |
| tinybench | 2.9.0 | MIT | dev |
| tinyexec | 1.4.0 | MIT | dev |
| tinyglobby | 0.2.17 | MIT | dev |
| tinyrainbow | 3.2.0 | MIT | dev |
| tslib | 2.9.1 | 0BSD | dev, optional |
| typescript | 5.9.3 | Apache-2.0 | dev |
| undici | 7.29.0 | MIT | dev |
| undici-types | 7.16.0 | MIT | dev |
| unenv | 2.0.0-rc.24 | MIT | dev |
| vite | 8.4.0 | MIT | dev |
| vitest | 4.1.12 | MIT | dev |
| why-is-node-running | 2.3.0 | MIT | dev |
| workerd | 1.20260815.1 | Apache-2.0 | dev |
| wrangler | 4.124.0 | MIT OR Apache-2.0 | dev |
| ws | 8.21.0 | MIT | dev |
| youch | 4.1.0-beta.10 | MIT | dev |
| youch-core | 0.3.3 | MIT | dev |
| zod | 4.4.3 | MIT | dev |

<!-- END GENERATED DEPENDENCIES -->
