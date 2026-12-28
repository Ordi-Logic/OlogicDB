import { useTranslation } from 'react-i18next';
import logo from '../assets/logo.png';

export function Brand() {
  const { t } = useTranslation();
  return (
    <div className="brand">
      <img src={logo} alt="" />
      <div>
        <strong>OlogicDB</strong>
        <small>{t('brand.by')}</small>
      </div>
    </div>
  );
}
