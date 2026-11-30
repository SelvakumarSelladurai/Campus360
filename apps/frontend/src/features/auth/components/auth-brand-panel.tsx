import campusPhoto from '../../../assets/images/campus-login.webp'

export function AuthBrandPanel() {
  return (
    <aside className="auth-brand-panel" aria-labelledby="campus-message">
      <picture className="campus-photo" aria-hidden="true">
        <source media="(min-width: 820px)" srcSet={campusPhoto} type="image/webp" />
        <img alt="" width="1122" height="1402" fetchPriority="high" />
      </picture>
      <div className="campus-shade" aria-hidden="true" />
      <div className="campus-copy">
        <span className="campus-rule" aria-hidden="true" />
        <h2 id="campus-message">One platform.<br />Every campus.</h2>
        <p>Connect academics, administration and student success through one unified digital ecosystem.</p>
      </div>
    </aside>
  )
}
