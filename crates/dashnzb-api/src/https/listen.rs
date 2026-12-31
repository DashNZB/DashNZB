//! Addresses the web server can listen on.

use socket2::{Domain, Protocol, Socket, Type};
use std::io;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use tokio::net::TcpListener;

/// Addresses other devices can use to reach this computer, IPv4 first.
/// Link-local IPv6 addresses need a zone index, which browsers do not accept.
pub(crate) fn network_addresses() -> Vec<IpAddr> {
    let mut found: Vec<IpAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|interface| interface.is_oper_up())
        .map(|interface| interface.ip())
        .filter(|ip| offered(*ip))
        .collect();
    found.sort_unstable();
    found.dedup();
    found
}

fn offered(ip: IpAddr) -> bool {
    let link_local = match ip {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => v6.is_unicast_link_local(),
    };
    !ip.is_loopback() && !ip.is_unspecified() && !link_local
}

/// Whether the next start can listen on `host`. Only IP addresses are checked:
/// a name may resolve differently by then.
pub(crate) fn can_listen_on(host: &str) -> bool {
    let bare = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    bare.parse::<IpAddr>()
        .map_or(true, |ip| std::net::TcpListener::bind((ip, 0)).is_ok())
}

/// Bind an IP address. `::` also accepts IPv4, which some systems turn off by default.
pub(crate) async fn bind(addr: SocketAddr) -> io::Result<TcpListener> {
    if addr.ip() != IpAddr::V6(Ipv6Addr::UNSPECIFIED) {
        return TcpListener::bind(addr).await;
    }
    let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_only_v6(false)?;
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&addr.into())?;
    socket.listen(1024)?;
    TcpListener::from_std(socket.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_only_addresses_a_browser_on_another_device_can_open() {
        for ip in ["192.168.1.5", "10.0.0.20", "fd39::1", "2001:db8::5"] {
            assert!(offered(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "127.0.0.1",
            "0.0.0.0",
            "169.254.3.4",
            "::1",
            "::",
            "fe80::1",
        ] {
            assert!(!offered(ip.parse().unwrap()), "{ip}");
        }
        assert!(network_addresses().into_iter().all(offered));
    }

    #[test]
    fn rejects_addresses_of_other_computers() {
        for host in ["127.0.0.1", "0.0.0.0", "localhost", "nas.invalid"] {
            assert!(can_listen_on(host), "{host}");
        }
        for host in ["192.0.2.1", "2001:db8::1", "[2001:db8::1]"] {
            assert!(!can_listen_on(host), "{host}");
        }
    }

    #[tokio::test]
    async fn all_addresses_accepts_ipv4_clients() {
        if std::net::TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).is_err() {
            return; // No IPv6 on this computer.
        }
        let listener = bind("[::]:0".parse().unwrap()).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let (_, peer) = listener.accept().await.unwrap();
        assert_eq!(peer.port(), client.local_addr().unwrap().port());
        assert!(peer.ip().to_canonical().is_loopback());
    }
}
