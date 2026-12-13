import { useEffect, useId, useState } from 'react';

const mib = 1024 * 1024;
export const cameraUploadLimit = 100 * mib;
const formatSize = (bytes) => {
    const [scale, unit] = bytes >= mib ? [mib, 'MiB'] : bytes >= 1024 ? [1024, 'KiB'] : [1, 'byte'];
    return `${(bytes / scale).toLocaleString('id-ID', { maximumFractionDigits: 2 })} ${unit}`;
};

export function cameraVideoError(file, limit) {
    if (!file) return '';
    if (!/\.mp4$/i.test(file.name) || file.size === 0) return 'Pilih klip MP4 yang berisi video.';
    return file.size > limit ? `Ukuran klip melebihi batas unggah ${formatSize(limit)}.` : '';
}

export default function CameraVideoInput({ form, limit, preview = false, inputRef }) {
    const id = useId();
    const file = form.data.video;
    const error = cameraVideoError(file, limit) || form.errors.video;
    const [previewUrl, setPreviewUrl] = useState('');
    const [playbackError, setPlaybackError] = useState(false);

    useEffect(() => {
        setPreviewUrl('');
        setPlaybackError(false);
        if (!preview || !file || cameraVideoError(file, limit)) return;
        const url = URL.createObjectURL(file);
        setPreviewUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [file, limit, preview]);

    return <div className="space-y-2">
        <label htmlFor={id} className="ui-field-label">Unggah klip MP4</label>
        <input id={id} name="video" type="file" required className="ui-field-control" ref={inputRef} accept=".mp4,video/mp4"
            onChange={(event) => {
                form.clearErrors('video');
                form.setData('video', event.target.files[0] ?? null);
            }} aria-invalid={Boolean(error)} aria-describedby={`${id}-limit${error ? ` ${id}-error` : ''}`} />
        <p id={`${id}-limit`} className="ui-management-note ui-camera-upload-limit">Maksimal {formatSize(limit)}.</p>
        {file && <p className="break-all text-sm text-ui-text-secondary">{file.name} · {formatSize(file.size)}</p>}
        {error && <p id={`${id}-error`} role="alert">{error}</p>}
        {previewUrl && !playbackError && <video key={previewUrl} src={previewUrl} controls playsInline muted preload="metadata"
            onError={() => setPlaybackError(true)} aria-label="Pratinjau klip sebelum disimpan" className="w-full max-w-xl rounded-lg bg-slate-950" />}
        {playbackError && <p role="status" className="ui-management-note">Browser ini tidak dapat memutar pratinjau klip.</p>}
        {form.progress && <progress aria-label="Progres unggah klip" value={form.progress.percentage} max="100" />}
    </div>;
}
