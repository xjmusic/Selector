import { Modal } from '../components/Modal'
import { SHORTCUT_HELP } from './shortcuts'

export function HelpOverlay({ onClose }: { onClose(): void }) {
  return (
    <Modal
      title="Performing with XJ Selector"
      onClose={onClose}
      width="wide"
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus="">
          Close
        </button>
      }
    >
      <div className="pf-help" data-testid="perform-help">
        <p className="muted">
          The mix runs by itself: records are chosen, time-stretched, aligned and blended band by band. Do nothing and it stays in time. Everything you touch is on top of that plan, and every momentary effect slips back into phase when
          you let go.
        </p>
        <div className="pf-help-grid">
          {SHORTCUT_HELP.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              <dl>
                {group.items.map((item) => (
                  <div key={item.text}>
                    <dt>
                      {item.keys.map((key) => (
                        <kbd className="kbd" key={key}>
                          {key}
                        </kbd>
                      ))}
                    </dt>
                    <dd>{item.text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <section>
            <h3>Reading the timeline</h3>
            <dl className="pf-help-legend">
              <div>
                <dt>
                  <i className="pf-key-prime" />
                </dt>
                <dd>Yellow line through both lanes: the next record’s Preprime Break lands exactly on this record’s Postprime Break.</dd>
              </div>
              <div>
                <dt>
                  <i className="pf-key-solo" />
                </dt>
                <dd>Yellow section: the Prime Drop, always played solo. The hatched lane opposite is kept empty.</dd>
              </div>
              <div>
                <dt>
                  <i className="pf-key-lock" />
                </dt>
                <dd>Dashed orange line: lock-in. After it the next record can no longer be changed; its fades still can.</dd>
              </div>
              <div>
                <dt>
                  <i className="pf-key-swap" />
                </dt>
                <dd>Dotted red line: the low swap, placed where the two records’ low patterns are most alike (the MATCH strip under LOW).</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </Modal>
  )
}
