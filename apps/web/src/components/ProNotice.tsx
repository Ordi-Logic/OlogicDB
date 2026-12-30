import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export function ProNotice() {
  const { t } = useTranslation();
  return (
    <p className="pro-notice">
      <Icon name="lock" />
      {t('license.required')}
    </p>
  );
}
