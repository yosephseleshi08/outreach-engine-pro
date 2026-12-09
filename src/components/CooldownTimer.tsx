import React, { useEffect, useState } from 'react';
import { formatCooldownTime } from '../utils/antiSpamLock';

interface CooldownTimerProps {
  expiresAt: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

/**
 * Isolated 1-second ticking countdown display so parent workspace pages
 * never re-render every second while a DM or Warm-Up cooldown is active.
 */
export const CooldownTimer: React.FC<CooldownTimerProps> = ({
  expiresAt,
  prefix = '',
  suffix = '',
  className,
}) => {
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    expiresAt > 0 ? Math.max(0, expiresAt - Date.now()) : 0
  );

  useEffect(() => {
    if (!expiresAt || expiresAt <= Date.now()) {
      setRemainingMs(0);
      return;
    }

    const sync = () => {
      const rem = expiresAt - Date.now();
      setRemainingMs(rem > 0 ? rem : 0);
    };

    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  return (
    <span className={className}>
      {prefix}
      {formatCooldownTime(remainingMs)}
      {suffix}
    </span>
  );
};
