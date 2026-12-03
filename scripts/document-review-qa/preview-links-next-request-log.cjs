// Preloaded (`node --require`) into the browser check's own `next dev` on :3100 (task a2bbf765), never into the live
// dashboard. It changes nothing about how requests are handled: it appends one JSON line per /api request (method,
// address, Fetch Metadata headers and the status the dashboard answered with) to PREVIEW_QA_NEXT_LOG. The browser
// cannot report the status of a cross-site <img> request whose JSON answer Chrome's opaque-response blocking (ORB)
// withholds, so this is where the check reads whether the dashboard's proxy refused it.
const fs = require('node:fs');
const http = require('node:http');

const LOG = process.env.PREVIEW_QA_NEXT_LOG;
if (LOG) {
    const emit = http.Server.prototype.emit;
    http.Server.prototype.emit = function emitWithLog(event, req, res) {
        if (event === 'request' && req && res && /^\/api(?:\/|\?|$)/i.test(req.url || '')) {
            const entry = {
                t: new Date().toISOString(), pid: process.pid, method: req.method, url: req.url,
                site: req.headers['sec-fetch-site'] || null, dest: req.headers['sec-fetch-dest'] || null,
                mode: req.headers['sec-fetch-mode'] || null, origin: req.headers.origin || null,
            };
            // One line per request: when the answer is complete ('finish'), or when the connection closes first. Chrome's
            // ORB can cancel an <img> request once it has the answer's headers, before the body is done, and then
            // 'finish' never fires; the status is the one sent in those headers (null if none were sent).
            let written = false;
            const write = (answer) => {
                if (written) return;
                written = true;
                try { fs.appendFileSync(LOG, `${JSON.stringify({ ...entry, status: res.headersSent ? res.statusCode : null, answer })}\n`); } catch { /* the check reports a missing line */ }
            };
            res.once('finish', () => write('complete'));
            res.once('close', () => write(res.writableFinished ? 'complete' : 'connection closed by the client before the answer was complete'));
        }
        return emit.apply(this, arguments);
    };
}
