export function initialPackageProgress(record, serviceState) {
    if (record.activation_status === 'needs_review' || serviceState === 'needs_review' || record.invoice.status === 'cancelled') {
        return ['warning', 'Perlu review Admin'];
    }
    if (record.invoice.status === 'unpaid') {
        if (record.latest_payment_status === 'pending') return ['warning', 'Menunggu Konfirmasi Admin'];
        if (record.latest_payment_status === 'rejected') return ['danger', 'Pembayaran Ditolak'];
        return ['warning', 'Menunggu Pembayaran'];
    }
    if (record.invoice.status === 'paid' && record.activation_status === 'awaiting_activation') {
        return ['positive', 'Lunas — Menunggu Aktivasi'];
    }
    if (record.invoice.status === 'paid' && record.activation_status === 'activated') {
        if (serviceState === 'staying') return ['positive', 'Layanan Aktif'];
        if (serviceState === 'enrollment_only') return ['warning', 'Menunggu Penempatan Kamar'];
        return ['neutral', 'Layanan tidak aktif'];
    }
    return ['neutral', 'Status layanan belum tersedia'];
}
