import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'elevator-dev-secret-change-in-prod';

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload; // { id, name, role, company_id }
    next();
  } catch {
    return res.status(401).json({ error: 'انتهت صلاحية الجلسة، سجل دخول مرة أخرى' });
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'ليس لديك صلاحية لهذا الإجراء' });
    }
    next();
  };
}
