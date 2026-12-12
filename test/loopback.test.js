'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { listenFetchable } = require('../scripts/lib/loopback.js');

test('a server listens again until its port is one fetch will connect to', async () => {
  const handed = [6667, 10080, 51234];
  const closed = [];
  let port = 0;
  const server = {
    listen(asked, host, done) { port = handed.shift(); assert.deepEqual([asked, host], [0, '127.0.0.1']); done(); },
    address: () => ({ port }),
    close(done) { closed.push(port); done(); },
  };
  assert.equal(await listenFetchable(server), 51234);
  assert.deepEqual(closed, [6667, 10080], 'each refused port is given back before the next is asked for');
});
