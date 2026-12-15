// The raw command channel: the one place a command reaches a device unquoted.
//
// RouterOS has no shell and its CLI is full of characters the argv path forbids (spaces, ';',
// '[]', ':', '/'), so shell-quoting would corrupt it. That makes this the single highest-risk
// input in the platform, and the guard is what justifies it existing.
import { isRawSafe, buildCommand } from '../lib/sshexec.js';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

ok(isRawSafe('/system/identity/print'), 'a plain RouterOS command is allowed');
ok(isRawSafe('/file add name="x.pub" contents="ssh-ed25519 AAAA"'), 'quotes and spaces are allowed for RouterOS');
ok(isRawSafe(':put [/user ssh-keys find where key-owner~"netinv"]'), 'brackets and semicolons are allowed');
ok(isRawSafe('/a; /b; /c'), 'multiple statements are allowed — RouterOS needs them');

// A newline would let one call smuggle in statements the caller did not intend, and a NUL
// truncates at the C boundary. Both are refused outright.
ok(!isRawSafe('a\nb'), 'a newline is refused');
ok(!isRawSafe('a\rb'), 'a carriage return is refused');
ok(!isRawSafe('a\u0000b'), 'a NUL is refused');
ok(!isRawSafe(''), 'an empty command is refused');
ok(!isRawSafe(null), 'a non-string is refused');
ok(!isRawSafe('x'.repeat(9000)), 'an oversized command is refused');

// The argv path must keep rejecting anything RouterOS actually needs, which is why the two
// channels are separate. A single token with no metacharacters does pass — nothing needs quoting,
// so sending it verbatim is not a risk; the moment a command needs a space or ';' it is refused.
ok(buildCommand(['/system/identity/print']) === '/system/identity/print',
   'the argv path passes a token-free command through unchanged');
ok(buildCommand(['/system/identity/print;', ':put', '[/x]']) === null,
   'but refuses the moment a RouterOS command needs a space or metacharacter');
ok(buildCommand(['sh', '-c', 'echo ok']) !== null, 'and still builds shell commands');
ok(buildCommand(['sh -c echo']) === null, 'refusing an unquoted multi-word first token');

// The guard constrains SHAPE, not content: a RouterOS command that happens to contain the word
// "password" is legitimate (it is how you check a config), and redaction is a separate concern.
ok(isRawSafe('show running-config | include password'), 'content is not filtered — only newlines, NULs and length');

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
