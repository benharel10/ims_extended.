import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { decrypt, updateSession } from '@/lib/auth';

/** True when the request carries a session cookie with a valid, unexpired signature. */
async function hasValidSession(request: NextRequest): Promise<boolean> {
    const token = request.cookies.get('session')?.value;
    if (!token) return false;
    try {
        const payload = await decrypt(token);
        return Boolean(payload?.user?.id);
    } catch {
        return false;
    }
}

export async function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl;

    if (pathname.startsWith('/login')) {
        return (await updateSession(request)) ?? NextResponse.next();
    }

    // Protect all routes except login and static files (paths with an extension)
    if (!pathname.includes('.') && !(await hasValidSession(request))) {
        const res = NextResponse.redirect(new URL('/login', request.url));
        res.cookies.delete('session');
        return res;
    }

    return (await updateSession(request)) ?? NextResponse.next();
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - api (API routes — the iCount webhook authenticates with its own secret)
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         */
        '/((?!api|_next/static|_next/image|favicon.ico).*)',
    ],
};
