/**
 * Terms-of-service status of an account, read from Conveyor
 * GET /api/isTosAccepted?account=username
 *
 * The API is stateless (the session lives in the browser), so the caller
 * names the account instead of the server deriving it from a session.
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from '@/lib/cache/rate-limit';
import { getUserTags } from '@/lib/steem/client';

/** The tag Conveyor records when an account accepts the 2018-06-14 terms. */
export const TOS_ACCEPTED_TAG = 'accepted_tos_20180614';

/** Steem account names: 3 to 16 characters. */
const ACCOUNT_PATTERN = /^[a-z0-9.-]{3,16}$/;

export async function GET(request: NextRequest) {
  try {
    const rateLimit = await checkRateLimit(request, RATE_LIMITS.tosStatus);
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit.retryAfterSeconds);
    }

    const raw = request.nextUrl.searchParams.get('account');
    const account = raw
      ? raw.trim().toLowerCase().replace(/^@+/, '').trim()
      : '';

    if (!account) {
      return NextResponse.json(
        { error: 'Account is required' },
        { status: 400 }
      );
    }

    if (!ACCOUNT_PATTERN.test(account)) {
      return NextResponse.json({ error: 'Invalid account' }, { status: 400 });
    }

    const tags = await getUserTags(account);

    // Not cached: the status flips once, when the user accepts the terms.
    const response = NextResponse.json({
      accepted: tags.includes(TOS_ACCEPTED_TAG),
    });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error: unknown) {
    console.error('Error fetching terms-of-service status:', error);
    // Raw error only in server logs (above); clients get a generic message
    // and a non-200 status, so an error can never be mistaken for a verdict.
    return NextResponse.json(
      { error: 'Failed to fetch terms-of-service status' },
      { status: 503 }
    );
  }
}
