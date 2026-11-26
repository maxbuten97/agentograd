'use strict';

// relay/tunnel.js: reading the temporary public address out of what the tunnel service prints.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { addressIn, sshArguments } = require('../relay/tunnel');

test('the line that announces a tunnel gives its https address', () => {
  assert.equal(
    addressIn('0f629e934a97e3.app.lhr.life tunneled with tls termination, https://0f629e934a97e3.app.lhr.life'),
    'https://0f629e934a97e3.app.lhr.life',
  );
  assert.equal(addressIn('abc123.lhr.life tunneled with tls termination, https://abc123.lhr.life\r'), 'https://abc123.lhr.life');
  assert.equal(addressIn('X.LHR.LIFE tunneled with tls termination, HTTPS://ABC-1.LHR.LIFE'), 'https://abc-1.lhr.life');
});

test('colour codes of a terminal do not hide the address', () => {
  assert.equal(
    addressIn('\x1b[1mabc.app.lhr.life\x1b[0m tunneled with tls termination, \x1b[32mhttps://abc.app.lhr.life\x1b[0m'),
    'https://abc.app.lhr.life',
  );
});

test('the other lines the service prints announce nothing', () => {
  for (const line of [
    '',
    'Welcome to localhost.run!',
    'To set up and manage custom domains go to https://admin.localhost.run/',
    'create a free tunnel without a key at [http://localhost:3000/docs/faq#generating-an-ssh-key].',
    '** your connection id is 128.127.181.31:18280, please mention it if you send me a message about an issue. **',
    'This domain periodically rotates to a new one.',
    'https://abc.lhr.life',
  ]) assert.equal(addressIn(line), null, line);
});

test('only an https address on the service\'s own domain is taken', () => {
  const announce = address => `x tunneled with tls termination, ${address}`;
  for (const address of [
    'http://abc.lhr.life',
    'https://evil.example',
    'https://abc.lhr.life.evil.example',
    'https://abc.lhr.lifeguard.example',
    'https://evil.example/?next=abc.lhr.life',
    'https://lhr.life',
    'https://user:secret@abc.lhr.life',
    'https://abc_def.lhr.life',
  ]) assert.equal(addressIn(announce(address)), null, address);
  assert.equal(addressIn(announce('https://abc.lhr.life/some/path')), 'https://abc.lhr.life', 'a path after the host is not part of the address');
});

test('ssh is told to forward the relay\'s port and to keep the person\'s own keys and host list out of it', () => {
  const args = sshArguments({ port: 4848, knownHostsFile: 'C:\\Мой город\\data\\relay\\tunnel_known_hosts' });
  assert.deepEqual(args.slice(-3), ['-R', '80:127.0.0.1:4848', 'nokey@localhost.run']);
  const options = Object.fromEntries(args.slice(0, -3).filter(arg => arg !== '-o').map(arg => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]));
  assert.equal(options.PubkeyAuthentication, 'no');
  assert.equal(options.UserKnownHostsFile, '"C:/Мой город/data/relay/tunnel_known_hosts"');
  assert.equal(options.ExitOnForwardFailure, 'yes');
  assert.equal(args.filter(arg => arg === '-o').length, Object.keys(options).length, 'every option has its -o');
});
