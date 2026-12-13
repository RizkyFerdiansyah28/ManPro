export const cameraSources = {
    webcam: { label: 'Webcam browser', icon: 'video', description: 'Gunakan kamera perangkat pada browser petugas saat sesi pemantauan berlangsung.' },
    uploaded_video: { label: 'Berkas video privat', icon: 'records', description: 'Unggah klip MP4 sebagai simulasi CCTV pada kamar yang dipilih.' },
    rtsp: { label: 'Referensi RTSP', icon: 'camera', description: 'Simpan referensi kamera IP secara privat. Pendaftaran tidak menguji koneksi RTSP.' },
};

export const cameraSourceLabels = {
    keep: 'Pertahankan sumber tersimpan',
    replace: 'Ganti sumber secara eksplisit',
    clear: 'Kosongkan sumber',
};
