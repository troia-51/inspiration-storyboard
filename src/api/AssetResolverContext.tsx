import React, { createContext, useContext, useMemo } from 'react';
import { normalizeAssetPath } from '../core/types';

export type AssetUrlResolver = (path?: string) => string | undefined;

export const defaultAssetResolver: AssetUrlResolver = path => {
  if (!path) return undefined;
  return normalizeAssetPath(path) ?? path;
};

const AssetResolverContext = createContext<AssetUrlResolver>(defaultAssetResolver);

export const AssetResolverProvider: React.FC<{
  resolver?: (assetPath: string) => string;
  children: React.ReactNode;
}> = ({ resolver, children }) => {
  const value = useMemo<AssetUrlResolver>(
    () => resolver ? path => (path ? resolver(path) : undefined) : defaultAssetResolver,
    [resolver],
  );
  return <AssetResolverContext.Provider value={value}>{children}</AssetResolverContext.Provider>;
};

export function useAssetResolver(): AssetUrlResolver {
  return useContext(AssetResolverContext);
}
