'use client';

import { useEffect, useRef, useState } from 'react';
import type React from 'react';

interface UseExpandableSidebarOptions {
  isPinned: boolean;
  onTogglePin: () => void;
  keepExpanded?: boolean;
}

/**
 * Shared hover-to-expand, cursor-leave-to-collapse, Pin/Unpin, and touch/keyboard toggle
 * state used by both the main navigation rail and the AI chat sidebar rail.
 */
export function useExpandableSidebar({
  isPinned,
  onTogglePin,
  keepExpanded = false,
}: UseExpandableSidebarOptions) {
  const asideRef = useRef<HTMLElement>(null);
  const lastPointerTypeRef = useRef<string>('mouse');
  const [isHovered, setIsHovered] = useState(false);
  const [isToggledOpen, setIsToggledOpen] = useState(false);

  const isExpanded = isPinned || isHovered || isToggledOpen || keepExpanded;

  useEffect(() => {
    if (!isToggledOpen || isPinned) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (asideRef.current && !asideRef.current.contains(e.target as Node)) {
        setIsToggledOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsToggledOpen(false);
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isToggledOpen, isPinned]);

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
    lastPointerTypeRef.current = e.pointerType;
    if (e.pointerType !== 'touch') {
      setIsHovered(true);
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'touch') {
      setIsHovered(false);
      setIsToggledOpen(false);
    }
  };

  const handleHamburgerPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    lastPointerTypeRef.current = e.pointerType;
  };

  const handleHamburgerClick = () => {
    if (isPinned) return;
    setIsToggledOpen(prev => !prev);
  };

  const handlePinButtonClick = () => {
    onTogglePin();
    setIsToggledOpen(false);
  };

  const collapseAfterAction = () => {
    if (!isPinned) {
      setIsToggledOpen(false);
    }
  };

  return {
    asideRef,
    isExpanded,
    isToggledOpen,
    setIsToggledOpen,
    handlePointerEnter,
    handlePointerLeave,
    handleHamburgerPointerDown,
    handleHamburgerClick,
    handlePinButtonClick,
    collapseAfterAction,
  };
}
