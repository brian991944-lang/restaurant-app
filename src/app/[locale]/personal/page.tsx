import StaffCodesPanel from './StaffCodesPanel';

export const dynamic = 'force-dynamic';

/** Management → Códigos del personal. The page is admin-gated by AdminContext; the actions check again on the server. */
export default function StaffCodesPage() {
    return <StaffCodesPanel />;
}
