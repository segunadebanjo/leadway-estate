import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { useAuth } from './auth.jsx';

// The member's units (from open occupancies) and the one they are working on.
// The pick is a convenience only: the server re-checks every unitId it is sent.
const UnitContext = createContext({ units: [], unitId: null, setUnitId: () => {}, reload: () => {} });
const KEY = 'lwe.unit';

export function UnitProvider({ children }) {
  const { user } = useAuth();
  const [units, setUnits] = useState([]);
  const [unitId, setUnitIdState] = useState(() => {
    try {
      return Number(localStorage.getItem(KEY)) || null;
    } catch {
      return null;
    }
  });
  const member = user && ['RESIDENT', 'LANDLORD'].includes(user.role);

  const reload = useCallback(async () => {
    if (!member) return setUnits([]);
    try {
      setUnits((await api.get('/api/units/mine')).rows);
    } catch {
      setUnits([]);
    }
  }, [member]);
  useEffect(() => {
    reload();
  }, [reload, user?.id]);

  const setUnitId = useCallback((id) => {
    setUnitIdState(id);
    try {
      localStorage.setItem(KEY, String(id || ''));
    } catch {
      /* private mode */
    }
  }, []);

  const value = useMemo(() => {
    const ids = units.map((u) => u.unit.id);
    const home = units.find((u) => u.residesHere) || units[0];
    const current = ids.includes(unitId) ? unitId : home?.unit.id ?? null;
    return { units, unitId: current, unit: units.find((u) => u.unit.id === current) || null, setUnitId, reload };
  }, [units, unitId, setUnitId, reload]);

  return <UnitContext.Provider value={value}>{children}</UnitContext.Provider>;
}

export const useUnit = () => useContext(UnitContext);
export const unitName = (u) => (u ? `${u.block?.name ? `${u.block.name} · ` : ''}${u.label}` : '');
