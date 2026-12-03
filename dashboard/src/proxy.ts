import { NextResponse, type NextRequest } from 'next/server'
import { createTraceState, pinsFromEnv, traceRequest } from '@/lib/session-trace'
import { refusesCrossSiteApi } from '@/lib/cross-site-api'

/**
 * Middleware proxy — auth removed.
 * Single-user local app, no login required.
 * Requests pass through, except a cross-site request to an /api path that is
 * neither a top-level link nor a document's own content (lib/cross-site-api.ts,
 * task a2bbf765): the same rule the Nexus API applies before its routes.
 *
 * Redacted session trace (2026-09-25, task 5fbeff4a): one fixed line per
 * distinct reading per ten minutes naming the kind of Access session the
 * tunnel forwards to this dashboard (service token, person, none) and whether
 * its claims match the operator pins. No claim value, token, address, Client
 * ID or path is logged. It exists so the travel shell's real session becomes
 * attributable in praxis.log on its next page load, without a Nexus API
 * reload and without asking Robert to sign in. Diagnostic only: it never
 * changes a request or a response, and it confers nothing.
 */
const sessionTrace = createTraceState()

export async function proxy(request: NextRequest) {
    try {
        const line = traceRequest(request.headers, pinsFromEnv(process.env), sessionTrace)
        if (line) console.log(line)
    } catch {
        // The trace must never affect a request.
    }
    if (refusesCrossSiteApi({
        method: request.method,
        pathname: request.nextUrl.pathname,
        site: request.headers.get('sec-fetch-site'),
        dest: request.headers.get('sec-fetch-dest'),
    })) {
        return NextResponse.json({ error: 'Same-origin requests only', code: 'cross_site' }, { status: 403 })
    }
    return NextResponse.next({
        request: {
            headers: request.headers,
        },
    })
}

export const config = {
    matcher: [
        '/((?!_next/static|_next/image|favicon.ico|auth/callback|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
}
