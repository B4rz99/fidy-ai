export const ChannelStory = (): React.JSX.Element => (
  <div
    className="channel-story"
    aria-label="Una transacción de ejemplo, tres formas de consultarla"
  >
    <div className="channel-card">
      <span className="channel-label">WhatsApp</span>
      <p className="channel-message">Pagué $28.000 de almuerzo en Crepes.</p>
      <small>Listo, quedó registrado. ✓</small>
    </div>
    <span className="channel-connector" aria-hidden="true">
      →
    </span>
    <div className="channel-card">
      <span className="channel-label">Web app</span>
      <div className="channel-transaction">
        <strong>Crepes</strong>
        <strong>− $28.000</strong>
      </div>
      <small>Restaurantes · COP</small>
      <div className="channel-budget">
        <span />
      </div>
    </div>
    <span className="channel-connector" aria-hidden="true">
      →
    </span>
    <div className="channel-card">
      <span className="channel-label">Tu agente</span>
      <p>
        Tu último gasto en Restaurantes fue de <strong>$28.000 en Crepes.</strong>
      </p>
    </div>
    <p className="channel-caption">Datos de ejemplo.</p>
  </div>
);
