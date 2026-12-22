/** Files that hold secrets are remembered, but their contents are never shown. */
export const isSecretFile = (file) => /(^|\/)(\.env($|\.)|\.npmrc$|\.netrc$|\.pypirc$|id_(rsa|dsa|ecdsa|ed25519)$|credentials(\.json)?$|secrets?\.(json|ya?ml|toml)$|service-account.*\.json$)|\.(pem|key|p12|pfx|keystore|jks)$/i.test(file)
  && !/\.env\.(example|sample|template)$/i.test(file);
