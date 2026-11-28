import { getClaimState } from '@/app/actions/giftCardClaim';
import ClaimClient from './ClaimClient';

export const dynamic = 'force-dynamic';

/** The customer's page: state is read once here; the form runs on the client. */
export default async function ClaimPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const state = await getClaimState(token);
    return <ClaimClient token={token} initial={state} />;
}
