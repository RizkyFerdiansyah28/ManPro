export default function familyCctvCamera(camera, residentId, access) {
    if (access?.status !== 'allowed' || camera?.kind !== 'simulation_mp4') return null;
    if (camera.status === 'inactive') return camera.media_path === null ? camera : null;

    const prefix = `/keluarga/residents/${residentId}/camera/`;
    const path = camera.media_path;
    return camera.status === 'active' && typeof path === 'string' && path.startsWith(prefix)
        && /^[0-9a-f-]{36}\/media$/i.test(path.slice(prefix.length)) ? camera : null;
}
