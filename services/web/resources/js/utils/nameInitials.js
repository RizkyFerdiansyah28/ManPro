export default function nameInitials(name) {
    return name.trim().split(/\s+/u).slice(0, 2).map((word) => Array.from(word)[0]).join('').toLocaleUpperCase('id-ID');
}
