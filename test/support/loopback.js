'use strict';

// A loopback server for a test or a gate that fetches from it.

// The Fetch standard's bad ports from 1024 up, which fetch refuses and an OS can hand to listen(0).
const FETCH_BAD_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

// Listens on a loopback port that fetch will connect to, and returns it.
async function listenFetchable(server) {
  for (;;) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    if (!FETCH_BAD_PORTS.has(port)) return port;
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { FETCH_BAD_PORTS, listenFetchable };
