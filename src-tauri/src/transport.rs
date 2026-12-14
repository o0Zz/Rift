//! How `rift hook` and `rift mcp` reach the running app: a named pipe on Windows, a Unix socket elsewhere.
//! Every shell Rift starts knows its tab (RIFT_TAB_ID) and its Rift instance's pipe (RIFT_PIPE).

use std::time::Duration;

use crate::pty::TabId;

pub use sys::{Conn, Listener, connect};

/// Why a process cannot reach Rift.
pub enum Outside {
    /// Not started from a Rift tab.
    NoRift,
    /// RIFT_TAB_ID is not a tab id.
    BadTab,
}

/// The tab this process runs in and its Rift instance's pipe.
pub fn endpoint() -> Result<(TabId, String), Outside> {
    let (Ok(tab), Ok(pipe)) = (std::env::var("RIFT_TAB_ID"), std::env::var("RIFT_PIPE")) else {
        return Err(Outside::NoRift);
    };
    Ok((tab.parse().map_err(|_| Outside::BadTab)?, pipe))
}

/// Connects to `name`, trying again every 10 ms up to `tries` times: the server re-arms its pipe right after
/// each connection and may be busy.
pub fn connect_retry(
    name: &str,
    tries: u32,
) -> std::io::Result<impl std::io::Read + std::io::Write> {
    for _ in 0..tries {
        match connect(name) {
            Ok(conn) => return Ok(conn),
            Err(_) => std::thread::sleep(Duration::from_millis(10)),
        }
    }
    Err(std::io::ErrorKind::TimedOut.into())
}

/// The next connection to `listener`; a failed one (`what` names the channel) is reported and skipped.
pub async fn accept(listener: &mut Listener, what: &str) -> Conn {
    loop {
        match listener.accept().await {
            Ok(conn) => return conn,
            Err(e) => {
                eprintln!("rift: {what} connection failed: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

#[cfg(windows)]
mod sys {
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    pub type Conn = NamedPipeServer;

    fn path(name: &str) -> String {
        format!(r"\\.\pipe\{name}")
    }

    pub fn connect(name: &str) -> std::io::Result<std::fs::File> {
        // Read too: an MCP call waits for Rift's answer on the same connection.
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path(name))
    }

    pub struct Listener {
        path: String,
        next: NamedPipeServer,
    }

    impl Listener {
        pub fn bind(name: &str) -> std::io::Result<Self> {
            let path = path(name);
            let next = ServerOptions::new()
                .first_pipe_instance(true)
                .create(&path)?;
            Ok(Listener { path, next })
        }

        pub async fn accept(&mut self) -> std::io::Result<NamedPipeServer> {
            self.next.connect().await?;
            // Re-arm first: the next hook can connect (and write into the pipe buffer) while we read.
            let fresh = ServerOptions::new().create(&self.path)?;
            Ok(std::mem::replace(&mut self.next, fresh))
        }
    }
}

#[cfg(unix)]
mod sys {
    use std::path::PathBuf;

    use tokio::net::{UnixListener, UnixStream};

    pub type Conn = UnixStream;

    /// In the per-user runtime dir when there is one (only this user can connect).
    fn path(name: &str) -> PathBuf {
        crate::state::runtime_dir().join(format!("{name}.sock"))
    }

    pub fn connect(name: &str) -> std::io::Result<std::os::unix::net::UnixStream> {
        std::os::unix::net::UnixStream::connect(path(name))
    }

    pub struct Listener(UnixListener);

    impl Listener {
        pub fn bind(name: &str) -> std::io::Result<Self> {
            let path = path(name);
            let _ = std::fs::remove_file(&path); // left over by a crashed run with the same pid
            Ok(Listener(UnixListener::bind(path)?))
        }

        pub async fn accept(&mut self) -> std::io::Result<UnixStream> {
            Ok(self.0.accept().await?.0)
        }
    }
}
