//! Create Your World core, shared by the GUI (`create-your-world`) and the CLI (`cyw`).
//! Everything that downloads, verifies, installs, updates or changes the user's machine lives here, once.

pub mod account;
pub mod archive;
pub mod catalog;
pub mod ce;
pub mod cli_path;
pub mod companion;
pub mod downloads;
pub mod feedback;
pub mod github;
pub mod host;
pub mod hub;
pub mod ids;
pub mod install;
pub mod launch;
pub mod legal;
pub mod lock;
pub mod paths;
pub mod platform;
pub mod plugins;
pub mod procs;
pub mod runtime;
pub mod selfupdate;
pub mod settings;
pub mod statefile;
pub mod source;
#[cfg(test)]
pub(crate) mod testkeys;
#[cfg(test)]
pub(crate) mod testhttp;
pub mod util;
pub mod verify;
pub mod versions;
pub mod dataguard;
pub mod shared;
#[cfg(any(debug_assertions, feature = "test-feed"))]
pub mod testfeed;

/// Create Your World version (the GUI and the CLI ship together and share it).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
