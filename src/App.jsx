import { useState, useRef, useCallback, useEffect } from 'react'

// Valid TLDs from the provided list (lowercase)
const VALID_TLDS = new Set([
  'al', 'am', 'ar', 'at', 'aw',
  'be', 'ck', 'de', 'ge', 'gn',
  'ht', 'is', 'it', 'ke', 'ls',
  'ma', 'na', 'ro', 'th', 'ws'
])

// Cache for API responses
const cache = new Map()

// Regery API validation key
const REGERY_VALIDATION_KEY = '[DS2].639040720330563914.OoNEjAtDEIC4alfLQ1KRziDh1/SeZUjKn+KelH12ZQM=.Ijg0YTA1NWM4LTYzMzctNDkzYi1hZDQxLWZkZWE3ZDczMWIzZCI='

function App() {
  const [input, setInput] = useState('')
  const [words, setWords] = useState([]) // { original, domain, status: 'pending'|'checking'|'available'|'unavailable'|'error'|'invalid' }
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('whoisApiKey') || '')
  const [showApiKeyInput, setShowApiKeyInput] = useState(false)
  const [regeryExpired, setRegeryExpired] = useState(false)
  const [apiSource, setApiSource] = useState('regery') // 'regery' or 'whois'
  const pendingChecks = useRef(new Set())
  const textareaRef = useRef(null)

  // Save API key to localStorage
  const handleApiKeySave = (key) => {
    setApiKey(key)
    localStorage.setItem('whoisApiKey', key)
    setShowApiKeyInput(false)
  }

  // Parse a word and determine if it ends with a valid TLD
  const parseWord = (word) => {
    const clean = word.toLowerCase().trim()
    if (clean.length < 3) return { original: word, domain: null, tld: null }
    
    const ending = clean.slice(-2)
    if (VALID_TLDS.has(ending)) {
      const domain = clean.slice(0, -2) + '.' + ending
      return { original: word, domain, tld: ending }
    }
    return { original: word, domain: null, tld: null }
  }

  // Check domain via Regery API
  const checkViaRegery = async (domain) => {
    const response = await fetch('/api/regery/checkdomain', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        currency: 4,
        domains: domain,
        possibleActions: [1, 2, 3, 4],
        validationKey: REGERY_VALIDATION_KEY
      })
    })
    
    if (!response.ok) {
      throw new Error(`Regery API error: ${response.status}`)
    }
    
    const data = await response.json()
    
    // Check if validation key expired (API might return error in response)
    if (data?.error || data?.Error || (Array.isArray(data) && data.length === 0)) {
      throw new Error('Regery validation key may have expired')
    }
    
    const domainResult = Array.isArray(data) ? data[0] : data
    
    // Check IsSupported and IsAvailable
    if (!domainResult?.IsSupported) {
      return 'unsupported'
    }
    
    return domainResult?.IsAvailable ? 'available' : 'unavailable'
  }

  // Check domain via WhoisXML API (fallback)
  const checkViaWhois = async (domain) => {
    if (!apiKey) {
      throw new Error('No WhoisXML API key configured')
    }
    
    const response = await fetch(
      `/api/whois?apiKey=${apiKey}&domainName=${domain}`
    )
    const data = await response.json()
    const availability = data?.DomainInfo?.domainAvailability
    return availability === 'AVAILABLE' ? 'available' : 'unavailable'
  }

  // Check domain availability (tries Regery first, falls back to WhoisXML)
  const checkDomain = useCallback(async (domain) => {
    if (cache.has(domain)) return cache.get(domain)
    if (pendingChecks.current.has(domain)) return null

    pendingChecks.current.add(domain)

    try {
      let result
      
      // Try Regery first if not expired
      if (!regeryExpired) {
        try {
          result = await checkViaRegery(domain)
          setApiSource('regery')
        } catch (regeryErr) {
          console.warn('Regery API failed, switching to WhoisXML:', regeryErr.message)
          setRegeryExpired(true)
          setApiSource('whois')
          
          // Fall back to WhoisXML
          if (apiKey) {
            result = await checkViaWhois(domain)
          } else {
            return 'error'
          }
        }
      } else {
        // Regery expired, use WhoisXML
        if (!apiKey) return 'error'
        result = await checkViaWhois(domain)
      }
      
      cache.set(domain, result)
      return result
    } catch (err) {
      console.error('Error checking domain:', domain, err)
      return 'error'
    } finally {
      pendingChecks.current.delete(domain)
    }
  }, [apiKey, regeryExpired])

  // Process input and update words
  const processInput = useCallback((text) => {
    // Split by whitespace, commas, newlines but keep track of positions
    const rawWords = text.split(/[\s,\n]+/).filter(w => w.length > 0)
    
    // Check if the text ends with a separator (meaning last word is complete)
    const endsWithSeparator = /[\s,\n]$/.test(text)
    
    const parsed = rawWords.map((word, index) => {
      const isLastWord = index === rawWords.length - 1
      const isComplete = !isLastWord || endsWithSeparator
      
      const { original, domain, tld } = parseWord(word)
      
      if (!domain) {
        return { original, domain: null, tld: null, status: isComplete ? 'invalid' : 'typing' }
      }
      
      // If word is still being typed, don't check yet
      if (!isComplete) {
        return { original, domain, tld, status: 'typing' }
      }
      
      // Check cache first
      if (cache.has(domain)) {
        return { original, domain, tld, status: cache.get(domain) }
      }
      
      return { original, domain, tld, status: 'pending' }
    })
    
    setWords(parsed)
    return parsed
  }, [])

  // Handle input change
  const handleInputChange = (e) => {
    const text = e.target.value
    setInput(text)
    processInput(text)
  }

  // Trigger domain checks
  useEffect(() => {
    // Need either Regery available OR WhoisXML API key
    if (regeryExpired && !apiKey) return

    const pendingWords = words.filter(w => w.status === 'pending' && w.domain)
    if (pendingWords.length === 0) return

    // Mark as checking
    setWords(prev => prev.map(w => 
      w.status === 'pending' && w.domain ? { ...w, status: 'checking' } : w
    ))

    // Check each domain
    pendingWords.forEach(async (word) => {
      const result = await checkDomain(word.domain)
      if (result) {
        setWords(prev => prev.map(w => 
          w.domain === word.domain ? { ...w, status: result } : w
        ))
      }
    })
  }, [words, apiKey, checkDomain, regeryExpired])

  // Get status color and styles
  const getWordStyles = (status) => {
    switch (status) {
      case 'available':
        return { 
          background: 'rgba(0, 212, 170, 0.2)', 
          color: '#00d4aa',
          border: '1px solid rgba(0, 212, 170, 0.4)'
        }
      case 'unavailable':
        return { 
          background: 'rgba(255, 61, 127, 0.15)', 
          color: '#8a5a6a',
          border: '1px solid rgba(255, 61, 127, 0.2)',
          textDecoration: 'line-through',
          opacity: 0.6
        }
      case 'checking':
        return { 
          background: 'rgba(255, 159, 67, 0.2)', 
          color: '#ff9f43',
          border: '1px solid rgba(255, 159, 67, 0.4)',
          animation: 'pulse 1.5s ease-in-out infinite'
        }
      case 'error':
        return { 
          background: 'rgba(255, 107, 107, 0.2)', 
          color: '#ff6b6b',
          border: '1px solid rgba(255, 107, 107, 0.4)'
        }
      case 'invalid':
        return { 
          background: 'rgba(138, 138, 154, 0.1)', 
          color: '#5a5a6a',
          border: '1px solid rgba(138, 138, 154, 0.2)',
          opacity: 0.5
        }
      case 'typing':
        return { 
          background: 'rgba(138, 138, 154, 0.15)', 
          color: '#9a9aaa',
          border: '1px dashed rgba(138, 138, 154, 0.4)',
        }
      case 'unsupported':
        return { 
          background: 'rgba(138, 100, 200, 0.15)', 
          color: '#9a7acc',
          border: '1px solid rgba(138, 100, 200, 0.3)',
        }
      default:
        return { 
          background: 'rgba(138, 138, 154, 0.1)', 
          color: '#8a8a9a',
          border: '1px solid rgba(138, 138, 154, 0.2)'
        }
    }
  }

  const stats = {
    available: words.filter(w => w.status === 'available').length,
    unavailable: words.filter(w => w.status === 'unavailable').length,
    checking: words.filter(w => w.status === 'checking').length,
    invalid: words.filter(w => w.status === 'invalid').length,
    typing: words.filter(w => w.status === 'typing').length,
    unsupported: words.filter(w => w.status === 'unsupported').length,
    total: words.length
  }

  return (
    <div style={styles.container}>
      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.5; }
        }
        textarea::placeholder {
          color: #4a4a5a;
        }
        textarea:focus {
          outline: none;
          border-color: var(--accent-cyan);
          box-shadow: 0 0 0 3px rgba(0, 212, 170, 0.1);
        }
      `}</style>

      <header style={styles.header}>
        <div style={styles.headerContent}>
          <h1 style={styles.title}>
            <span style={styles.titleAccent}>TLD</span> Explorer
          </h1>
          <p style={styles.subtitle}>
            Find available domains ending in country-code TLDs
          </p>
        </div>
        <button 
          style={{
            ...styles.apiKeyButton,
            ...(!apiKey ? { borderColor: 'var(--accent-orange)', color: 'var(--accent-orange)' } : {})
          }}
          onClick={() => setShowApiKeyInput(!showApiKeyInput)}
        >
          {apiKey ? '🔑 API Key Set' : '⚠️ Set API Key'}
        </button>
      </header>

      {showApiKeyInput && (
        <div style={styles.apiKeyPanel}>
          <input
            type="password"
            placeholder="Enter your WhoisXML API key..."
            defaultValue={apiKey}
            style={styles.apiKeyInput}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleApiKeySave(e.target.value)
            }}
          />
          <button 
            style={styles.saveButton}
            onClick={(e) => handleApiKeySave(e.target.previousSibling.value)}
          >
            Save
          </button>
        </div>
      )}

      <main style={styles.main}>
        <div style={styles.inputSection}>
          <div style={styles.tldList}>
            <span style={styles.tldLabel}>Valid TLDs:</span>
            {[...VALID_TLDS].map(tld => (
              <span key={tld} style={styles.tldTag}>.{tld}</span>
            ))}
          </div>

          <textarea
            ref={textareaRef}
            value={input}
            onChange={handleInputChange}
            placeholder="Type words here... e.g., 'portal' → port.al, 'ultimate' → ultim.at"
            style={styles.textarea}
            spellCheck={false}
          />

          {words.length > 0 && (
            <div style={styles.statsBar}>
              <span style={styles.statItem}>
                <span style={{...styles.statDot, background: 'var(--available)'}}></span>
                {stats.available} available
              </span>
              <span style={styles.statItem}>
                <span style={{...styles.statDot, background: 'var(--unavailable)'}}></span>
                {stats.unavailable} taken
              </span>
              {stats.checking > 0 && (
                <span style={styles.statItem}>
                  <span style={{...styles.statDot, background: 'var(--checking)'}}></span>
                  {stats.checking} checking
                </span>
              )}
              {stats.invalid > 0 && (
                <span style={styles.statItem}>
                  <span style={{...styles.statDot, background: '#5a5a6a'}}></span>
                  {stats.invalid} no match
                </span>
              )}
            </div>
          )}
        </div>

        <div style={styles.resultsSection}>
          <h2 style={styles.resultsTitle}>Results</h2>
          
          {!apiKey && (
            <div style={styles.warningBox}>
              ⚠️ Please set your WhoisXML API key to check domain availability
            </div>
          )}

          <div style={styles.wordsGrid}>
            {words.map((word, idx) => (
              <div 
                key={`${word.original}-${idx}`}
                style={{...styles.wordCard, ...getWordStyles(word.status)}}
                title={word.status === 'typing' ? 'Still typing...' : word.status === 'unsupported' ? `${word.domain} - TLD not supported by Regery` : word.domain ? `${word.domain} - ${word.status}` : 'No valid TLD ending'}
              >
                <span style={styles.wordOriginal}>{word.original}</span>
                {word.domain && (
                  <span style={styles.wordDomain}>{word.domain}</span>
                )}
                {word.status === 'checking' && (
                  <span style={styles.spinner}>⟳</span>
                )}
              </div>
            ))}
          </div>

          {words.length === 0 && (
            <div style={styles.emptyState}>
              <div style={styles.emptyIcon}>🔍</div>
              <p>Start typing words to check domain availability</p>
              <p style={styles.emptyHint}>
                Words ending in valid TLDs will be automatically detected
              </p>
            </div>
          )}
        </div>
      </main>

      <footer style={styles.footer}>
        <p>
          <span style={styles.apiSourceBadge}>
            {regeryExpired ? '🔑 WhoisXML API' : '🌐 Regery API'}
          </span>
          {' · '}
          Cached: {cache.size} domains
        </p>
      </footer>
    </div>
  )
}

const styles = {
  container: {
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    padding: '0 24px',
    maxWidth: '1200px',
    margin: '0 auto',
    width: '100%',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '32px 0',
    borderBottom: '1px solid var(--border-color)',
    flexWrap: 'wrap',
    gap: '16px',
  },
  headerContent: {},
  title: {
    fontSize: '2.5rem',
    fontWeight: 700,
    letterSpacing: '-0.02em',
    marginBottom: '4px',
  },
  titleAccent: {
    background: 'linear-gradient(135deg, var(--accent-cyan), var(--accent-pink))',
    WebkitBackgroundClip: 'text',
    WebkitTextFillColor: 'transparent',
  },
  subtitle: {
    color: 'var(--text-secondary)',
    fontSize: '1rem',
  },
  apiKeyButton: {
    background: 'var(--bg-tertiary)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-primary)',
    padding: '10px 20px',
    borderRadius: '8px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: '0.9rem',
    transition: 'all 0.2s ease',
  },
  apiKeyPanel: {
    display: 'flex',
    gap: '12px',
    padding: '20px 0',
    borderBottom: '1px solid var(--border-color)',
  },
  apiKeyInput: {
    flex: 1,
    background: 'var(--bg-secondary)',
    border: '1px solid var(--border-color)',
    color: 'var(--text-primary)',
    padding: '12px 16px',
    borderRadius: '8px',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.9rem',
  },
  saveButton: {
    background: 'var(--accent-cyan)',
    border: 'none',
    color: 'var(--bg-primary)',
    padding: '12px 24px',
    borderRadius: '8px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontWeight: 600,
    fontSize: '0.9rem',
  },
  main: {
    flex: 1,
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '32px',
    padding: '32px 0',
  },
  inputSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  tldList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    alignItems: 'center',
    padding: '16px',
    background: 'var(--bg-secondary)',
    borderRadius: '12px',
    border: '1px solid var(--border-color)',
  },
  tldLabel: {
    color: 'var(--text-secondary)',
    fontSize: '0.85rem',
    marginRight: '8px',
  },
  tldTag: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.8rem',
    padding: '4px 8px',
    background: 'var(--bg-tertiary)',
    borderRadius: '4px',
    color: 'var(--accent-cyan)',
  },
  textarea: {
    width: '100%',
    minHeight: '300px',
    background: 'var(--bg-secondary)',
    border: '2px solid var(--border-color)',
    borderRadius: '12px',
    padding: '20px',
    color: 'var(--text-primary)',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '1rem',
    lineHeight: 1.6,
    resize: 'vertical',
    transition: 'border-color 0.2s ease, box-shadow 0.2s ease',
  },
  statsBar: {
    display: 'flex',
    gap: '20px',
    flexWrap: 'wrap',
  },
  statItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '0.9rem',
    color: 'var(--text-secondary)',
  },
  statDot: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
  },
  resultsSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  resultsTitle: {
    fontSize: '1.25rem',
    fontWeight: 600,
    color: 'var(--text-secondary)',
  },
  warningBox: {
    padding: '16px 20px',
    background: 'rgba(255, 159, 67, 0.1)',
    border: '1px solid rgba(255, 159, 67, 0.3)',
    borderRadius: '8px',
    color: 'var(--accent-orange)',
  },
  wordsGrid: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    alignContent: 'flex-start',
  },
  wordCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '12px 16px',
    borderRadius: '10px',
    transition: 'all 0.2s ease',
    position: 'relative',
  },
  wordOriginal: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.95rem',
    fontWeight: 500,
  },
  wordDomain: {
    fontSize: '0.75rem',
    opacity: 0.7,
  },
  spinner: {
    position: 'absolute',
    top: '8px',
    right: '8px',
    animation: 'spin 1s linear infinite',
    fontSize: '0.9rem',
  },
  emptyState: {
    textAlign: 'center',
    padding: '60px 20px',
    color: 'var(--text-secondary)',
  },
  emptyIcon: {
    fontSize: '3rem',
    marginBottom: '16px',
    opacity: 0.5,
  },
  emptyHint: {
    fontSize: '0.9rem',
    opacity: 0.7,
    marginTop: '8px',
  },
  footer: {
    padding: '20px 0',
    borderTop: '1px solid var(--border-color)',
    textAlign: 'center',
    color: 'var(--text-secondary)',
    fontSize: '0.85rem',
  },
  apiSourceBadge: {
    padding: '4px 10px',
    background: 'var(--bg-tertiary)',
    borderRadius: '4px',
    fontSize: '0.8rem',
  },
}

// Add responsive styles
if (typeof window !== 'undefined' && window.innerWidth < 768) {
  styles.main.gridTemplateColumns = '1fr'
}

export default App

