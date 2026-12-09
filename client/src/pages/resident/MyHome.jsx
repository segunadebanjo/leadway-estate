import { Link } from 'react-router-dom';
import { Badge, Card, Empty, PageHeader } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { date, fullName } from '../../format.js';
import { unitName, useUnit } from '../../unit.jsx';

/** A member's units: what they own or rent, and (for owners) who lives there now. */
export default function MyHome() {
  const { units, unitId, setUnitId } = useUnit();
  return (
    <>
      <PageHeader
        title="My home"
        subtitle="The units you own or rent in the estate"
        actions={<Link className="btn btn-ghost" to="/household"><Icon name="users" size={17} /> Household & vehicles</Link>}
      />
      {!units.length ? (
        <Card>
          <Empty icon="building" title="No unit on record">
            The estate office has not linked you to a unit yet. Contact them if your plot is missing.
          </Empty>
        </Card>
      ) : (
        <div className="grid grid-2">
          {units.map((o) => (
            <Card
              key={o.occupancyId}
              title={unitName(o.unit)}
              actions={units.length > 1 && (o.unit.id === unitId ? <span className="chip">Selected</span> : <button className="btn btn-ghost btn-small" onClick={() => setUnitId(o.unit.id)}>Act for this unit</button>)}
            >
              <div className="actions" style={{ marginBottom: 10 }}>
                <Badge status={o.kind} label={o.kind === 'OWNER' ? 'Owner' : 'Tenant'} />
                {o.kind === 'OWNER' && !o.residesHere && <span className="chip">You live elsewhere</span>}
                {o.unit.unitType && <span className="chip">{o.unit.unitType}</span>}
              </div>
              <dl className="kv">
                <dt>Since</dt>
                <dd>{date(o.startDate)}</dd>
                {o.kind === 'OWNER' && (
                  <>
                    <dt>Living there</dt>
                    <dd>
                      {o.occupants.length ? (
                        <ul className="list-plain">
                          {o.occupants.map((x) => (
                            <li key={x.user.id} style={{ padding: '4px 0' }}>
                              {fullName(x.user)} <span className="muted small">({x.kind.toLowerCase()}{x.user.phone ? `, ${x.user.phone}` : ''})</span>
                            </li>
                          ))}
                        </ul>
                      ) : o.residesHere ? 'You' : <span className="muted">Nobody recorded</span>}
                    </dd>
                  </>
                )}
              </dl>
            </Card>
          ))}
        </div>
      )}
      <p className="muted small">Moving out, selling or letting? Tell the estate office so your bills follow the right person.</p>
    </>
  );
}
