// Stand-in for node:path (Windows paths; only the calls lib/ uses).
const SEP = '\\';
const clean = (p) => {
  const s = String(p).replace(/\//g, SEP);
  const unc = s.startsWith(SEP + SEP);
  const out = s.replace(/\\{2,}/g, SEP);
  return unc ? SEP + out : out;
};
const join = (...parts) => clean(parts.filter((x) => x !== '' && x != null).join(SEP)).replace(/\\$/, '') || '.';
const dirname = (p) => {
  const s = clean(p).replace(/\\$/, '');
  const i = s.lastIndexOf(SEP);
  if (i < 0) return '.';
  if (i === 2 && s[1] === ':') return s.slice(0, 3);
  return s.slice(0, i) || SEP;
};
const basename = (p, ext) => {
  const b = clean(p).replace(/\\$/, '').split(SEP).pop();
  return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
};
const path = { sep: SEP, join, dirname, basename };
export default path;
export { SEP as sep, join, dirname, basename };
