import {
  type ButtonVariant as DesignVariant,
  FamButton,
  type FamButtonProps,
} from '../design/familiars-ui';
import { cn, type Density } from './utils';

/**
 * OpenCoven/ui's names for the app's one button.
 *
 * The vendored composer speaks upstream's vocabulary (`variant="presence"`,
 * `density`, `size="icon"`). This translates it and keeps upstream's `data-*`
 * hooks; the button itself, and every style, is `FamButton`.
 */
export type ButtonVariant = 'presence' | 'outline' | 'ghost' | 'destructive';

const VARIANT: Readonly<Record<ButtonVariant, DesignVariant>> = {
  presence: 'primary',
  outline: 'secondary',
  ghost: 'ghost',
  destructive: 'danger',
};

export type ButtonProps = Omit<FamButtonProps, 'variant' | 'size' | 'leadingIcon' | 'busy'> &
  Readonly<{
    variant?: ButtonVariant;
    density?: Density;
    size?: 'default' | 'icon';
  }>;

export function Button({
  className,
  variant = 'outline',
  density = 'default',
  size = 'default',
  ...props
}: ButtonProps) {
  return (
    <FamButton
      data-slot="button"
      data-variant={variant}
      data-size={size}
      variant={VARIANT[variant]}
      size={density === 'compact' ? 'sm' : 'md'}
      className={cn(size === 'icon' && 'fr-btn--icon', className)}
      {...props}
    />
  );
}
