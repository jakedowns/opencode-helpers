'use strict';

// Test-only stand-in for the host-provided @opencode/plugin/rpc package.
const Rpc = { define: (value) => value };
module.exports = { Rpc };
