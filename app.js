const { useState, useEffect, useRef, useCallback } = React;

const App = () => {
    const [activeTab, setActiveTab] = useState('scan');
    const [isProcessing, setIsProcessing] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [imageFile, setImageFile] = useState(null);
    const [imagePreview, setImagePreview] = useState(null);
    const [ocrResult, setOcrResult] = useState(null);
    const [error, setError] = useState(null);
    const [copySuccess, setCopySuccess] = useState('');
    const [showCaptureOptions, setShowCaptureOptions] = useState(false);
    
    // Settings
    const [settings, setSettings] = useState(() => {
        const saved = localStorage.getItem('qscan-settings');
        return saved ? JSON.parse(saved) : {
            provider: 'pollinations',
            model: 'openai',
            apiKey: '',
            customEndpoint: '',
            outputFormat: 'both',
            // New API endpoint settings
            databaseEndpoint: '',
            databaseApiKey: '',
            autoSendToDatabase: false
        };
    });
    
    const fileInputRef = useRef(null);
    const cameraInputRef = useRef(null);
    
    useEffect(() => {
        localStorage.setItem('qscan-settings', JSON.stringify(settings));
    }, [settings]);
    
    const handleFileSelect = (event) => {
        const file = event.target.files[0];
        if (file && file.type.startsWith('image/')) {
            setImageFile(file);
            const reader = new FileReader();
            reader.onload = (e) => setImagePreview(e.target.result);
            reader.readAsDataURL(file);
            setError(null);
        }
        setShowCaptureOptions(false);
    };
    
    const handleCameraCapture = () => {
        setShowCaptureOptions(true);
    };

    const handleGallerySelect = () => {
        fileInputRef.current?.click();
    };

    const handleCameraSelect = () => {
        cameraInputRef.current?.click();
    };
    
    const processDocument = async () => {
        if (!imageFile) {
            setError('Please select an image first');
            return;
        }
        
        setIsProcessing(true);
        setError(null);
        
        try {
            const base64 = await convertToBase64(imageFile);
            const prompt = `Analyze this document image and extract all text content. Return the response in this exact JSON format:
{
  "document_type": "receipt|prescription|note|invoice|contract|form|other",
  "confidence": 0.95,
  "formatted_text": "Clean, readable version of the text with proper formatting and line breaks",
  "structured_data": {
    "title": "Document title or heading",
    "date": "Date if found",
    "total_amount": "Amount if applicable",
    "items": [],
    "key_fields": {}
  },
  "raw_text": "All extracted text exactly as it appears"
}

Be thorough and accurate. If it's a receipt, extract items and prices. If it's a prescription, extract medication details. If it's a note, maintain structure and formatting.`;
            
            let result;
            
            if (settings.provider === 'pollinations') {
                const response = await fetch('https://text.pollinations.ai/openai', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        model: settings.model || 'openai',
                        messages: [
                            {
                                role: 'user',
                                content: [
                                    { type: 'text', text: prompt },
                                    { type: 'image_url', image_url: { url: base64 } }
                                ]
                            }
                        ],
                        max_tokens: 2000
                    })
                });
                
                if (!response.ok) {
                    throw new Error(`API Error: ${response.status}`);
                }
                
                const data = await response.json();
                result = data.choices?.[0]?.message?.content || data.content || '';
            } else if (settings.customEndpoint && settings.apiKey) {
                const response = await fetch(settings.customEndpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${settings.apiKey}`
                    },
                    body: JSON.stringify({
                        model: settings.model,
                        messages: [
                            {
                                role: 'user',
                                content: [
                                    { type: 'text', text: prompt },
                                    { type: 'image_url', image_url: { url: base64 } }
                                ]
                            }
                        ]
                    })
                });
                
                if (!response.ok) {
                    throw new Error(`Custom API Error: ${response.status}`);
                }
                
                const data = await response.json();
                result = data.choices?.[0]?.message?.content || '';
            } else {
                throw new Error('Please configure API settings first');
            }
            
            let parsedResult;
            try {
                const jsonMatch = result.match(/\{[\s\S]*\}/);
                const jsonString = jsonMatch ? jsonMatch[0] : result;
                parsedResult = JSON.parse(jsonString);
            } catch (e) {
                parsedResult = {
                    document_type: 'other',
                    confidence: 0.8,
                    formatted_text: result,
                    structured_data: {
                        title: 'Extracted Text',
                        raw_content: result
                    },
                    raw_text: result
                };
            }
            
            setOcrResult(parsedResult);
            setActiveTab('results');
            
            // Auto-send to database if enabled
            if (settings.autoSendToDatabase && settings.databaseEndpoint) {
                await sendToDatabase(parsedResult);
            }
            
        } catch (err) {
            setError(`Processing failed: ${err.message}`);
        } finally {
            setIsProcessing(false);
        }
    };
    
    const convertToBase64 = (file) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => resolve(reader.result);
            reader.onerror = error => reject(error);
        });
    };
    
    const copyToClipboard = async (text, type) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopySuccess(type);
            setTimeout(() => setCopySuccess(''), 2000);
        } catch (err) {
            setError('Failed to copy to clipboard');
        }
    };
    
    const sendToDatabase = async (dataToSend = null) => {
        if (!settings.databaseEndpoint) {
            setError('Database endpoint not configured. Please configure it in Settings first.');
            return;
        }
        
        const data = dataToSend || ocrResult;
        if (!data) {
            setError('No data to send');
            return;
        }
        
        try {
            // Add metadata to the payload
            const payload = {
                ...data.structured_data,
                metadata: {
                    document_type: data.document_type,
                    confidence: data.confidence,
                    processed_at: new Date().toISOString(),
                    source: 'QScan'
                },
                formatted_text: data.formatted_text,
                raw_text: data.raw_text
            };
            
            const headers = {
                'Content-Type': 'application/json'
            };
            
            if (settings.databaseApiKey) {
                headers['Authorization'] = `Bearer ${settings.databaseApiKey}`;
            }
            
            const response = await fetch(settings.databaseEndpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload)
            });
            
            if (!response.ok) {
                throw new Error(`Database API Error: ${response.status} ${response.statusText}`);
            }
            
            setCopySuccess('database');
            setTimeout(() => setCopySuccess(''), 2000);
        } catch (err) {
            setError(`Failed to send to database: ${err.message}`);
        }
    };
    
    return React.createElement('div', { className: 'min-h-screen mobile-padding py-4 md:p-6 relative z-10' },
        // Header
        React.createElement('div', { className: 'glass-morphism rounded-2xl p-4 md:p-6 mb-4 md:mb-6' },
            React.createElement('div', { className: 'flex items-center justify-between flex-wrap gap-4' },
                React.createElement('div', { className: 'flex items-center space-x-3 md:space-x-4' },
                    React.createElement('div', { className: 'holographic-border rounded-xl p-1' },
                        React.createElement('div', { className: 'bg-black rounded-lg p-2 md:p-3 relative' },
                            React.createElement('div', { className: 'w-6 h-6 md:w-8 md:h-8 bg-gradient-to-br from-cyan-400 via-purple-500 to-pink-500 rounded-lg relative' },
                                React.createElement('div', { className: 'absolute inset-1 bg-black rounded opacity-20' })
                            )
                        )
                    ),
                    React.createElement('div', null,
                        React.createElement('h1', { className: 'text-xl md:text-3xl font-bold gradient-text' }, 'QScan'),
                        React.createElement('p', { className: 'text-gray-400 text-xs md:text-sm' }, 'AI-Powered Document Scanner')
                    )
                ),
                React.createElement('div', { className: 'flex items-center space-x-3 md:space-x-4' },
                    isProcessing && React.createElement('div', { className: 'processing-indicator flex items-center space-x-2 text-cyan-400' },
                        React.createElement('div', { className: 'w-2 h-2 bg-cyan-400 rounded-full animate-pulse' }),
                        React.createElement('span', { className: 'text-xs md:text-sm font-medium' }, 'Processing...')
                    ),
                    React.createElement('button', {
                        onClick: () => setShowSettings(true),
                        className: 'button-secondary p-2 md:p-3 rounded-xl pulse-glow transition-all'
                    },
                        React.createElement('svg', { 
                            className: 'w-5 h-5 md:w-6 md:h-6 text-cyan-400',
                            fill: 'none',
                            stroke: 'currentColor',
                            viewBox: '0 0 24 24'
                        },
                            React.createElement('path', {
                                strokeLinecap: 'round',
                                strokeLinejoin: 'round',
                                strokeWidth: 2,
                                d: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z'
                            }),
                            React.createElement('path', {
                                strokeLinecap: 'round',
                                strokeLinejoin: 'round',
                                strokeWidth: 2,
                                d: 'M15 12a3 3 0 11-6 0 3 3 0 016 0z'
                            })
                        )
                    )
                )
            )
        ),
        
        // Tab Navigation (Mobile Optimized)
        React.createElement('div', { className: 'glass-card rounded-2xl p-2 mb-4 md:mb-6' },
            React.createElement('div', { className: 'flex mobile-spacing' },
                React.createElement('button', {
                    onClick: () => setActiveTab('scan'),
                    className: `flex-1 px-4 py-3 md:py-2 rounded-xl mobile-button transition-all font-medium ${
                        activeTab === 'scan' ? 'tab-active' : 'tab-inactive'
                    }`
                }, 
                    React.createElement('span', { className: 'mr-2' }, '📱'),
                    'Scanner'
                ),
                React.createElement('button', {
                    onClick: () => setActiveTab('results'),
                    className: `flex-1 px-4 py-3 md:py-2 rounded-xl mobile-button transition-all font-medium ${
                        activeTab === 'results' ? 'tab-active' : 'tab-inactive'
                    } ${ocrResult ? '' : 'opacity-50 cursor-not-allowed'}`
                },
                    React.createElement('span', { className: 'mr-2' }, '📋'),
                    'Results'
                )
            )
        ),
        
        // Main Content
        React.createElement('div', { className: 'grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6' },
            // Scanner Panel
            activeTab === 'scan' && React.createElement('div', { className: 'lg:col-span-2' },
                React.createElement('div', { className: 'glass-card rounded-2xl p-4 md:p-6 space-y-4 md:space-y-6' },
                    // Camera Viewfinder
                    React.createElement('div', { className: 'relative' },
                        React.createElement('div', { className: 'holographic-border rounded-2xl' },
                            React.createElement('div', { className: 'bg-black rounded-2xl p-4 scan-line relative' },
                                imagePreview ? 
                                    React.createElement('img', {
                                        src: imagePreview,
                                        alt: 'Document preview',
                                        className: 'w-full h-48 md:h-64 object-contain rounded-lg'
                                    }) :
                                    React.createElement('div', { className: 'w-full h-48 md:h-64 border-2 border-dashed border-gray-600 rounded-xl flex items-center justify-center' },
                                        React.createElement('div', { className: 'text-center' },
                                            React.createElement('div', { className: 'text-4xl md:text-6xl mb-2' }, '📄'),
                                            React.createElement('p', { className: 'text-gray-400 mobile-text-sm' }, 'Upload or capture document'),
                                            React.createElement('p', { className: 'text-gray-500 text-xs mt-1' }, 'Supports JPG, PNG, HEIC')
                                        )
                                    ),
                                // Scanning corners
                                React.createElement('div', { className: 'scan-corner top-left' }),
                                React.createElement('div', { className: 'scan-corner top-right' }),
                                React.createElement('div', { className: 'scan-corner bottom-left' }),
                                React.createElement('div', { className: 'scan-corner bottom-right' })
                            )
                        )
                    ),
                    
                    // File info
                    imageFile && React.createElement('div', { className: 'glass-morphism rounded-xl p-3 md:p-4' },
                        React.createElement('div', { className: 'flex items-center justify-between text-sm' },
                            React.createElement('span', { className: 'text-gray-300 truncate flex-1 mr-4' }, imageFile.name),
                            React.createElement('div', { className: 'flex space-x-3 text-xs text-gray-400' },
                                React.createElement('span', null, `${(imageFile.size / 1024 / 1024).toFixed(1)}MB`),
                                React.createElement('span', { className: 'status-info status-badge' }, 'Ready')
                            )
                        )
                    ),
                    
                    // Control Buttons (Mobile First)
                    React.createElement('div', { className: 'grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4' },
                        React.createElement('button', {
                            onClick: () => fileInputRef.current?.click(),
                            className: 'button-secondary px-4 py-3 md:py-4 rounded-xl mobile-button transition-all text-cyan-400 flex items-center justify-center space-x-2 hover:scale-105'
                        },
                            React.createElement('svg', { className: 'w-5 h-5', fill: 'currentColor', viewBox: '0 0 20 20' },
                                React.createElement('path', { d: 'M5.5 13a3.5 3.5 0 01-.369-6.98 4 4 0 117.753-1.977A4.5 4.5 0 1113.5 13H11V9.413l1.293 1.293a1 1 0 001.414-1.414l-3-3a1 1 0 00-1.414 0l-3 3a1 1 0 001.414 1.414L9 9.413V13H5.5z' })
                            ),
                            React.createElement('span', { className: 'font-medium' }, 'Upload')
                        ),
                        React.createElement('button', {
                            onClick: handleCameraCapture,
                            className: 'holographic-border rounded-xl pulse-glow'
                        },
                            React.createElement('div', { className: 'bg-black px-4 py-3 md:py-4 rounded-xl mobile-button flex items-center justify-center space-x-2' },
                                React.createElement('svg', { className: 'w-6 h-6 text-white', fill: 'currentColor', viewBox: '0 0 20 20' },
                                    React.createElement('path', { fillRule: 'evenodd', d: 'M4 5a2 2 0 00-2 2v8a2 2 0 002 2h12a2 2 0 002-2V7a2 2 0 00-2-2h-1.586a1 1 0 01-.707-.293l-1.121-1.121A2 2 0 0011.172 3H8.828a2 2 0 00-1.414.586L6.293 4.707A1 1 0 015.586 5H4zm6 9a3 3 0 100-6 3 3 0 000 6z' })
                                ),
                                React.createElement('span', { className: 'text-white font-semibold' }, 'Capture')
                            )
                        ),
                        React.createElement('button', {
                            onClick: processDocument,
                            disabled: !imageFile || isProcessing,
                            className: `px-4 py-3 md:py-4 rounded-xl mobile-button transition-all flex items-center justify-center space-x-2 font-semibold ${
                                imageFile && !isProcessing ? 
                                'button-primary text-white hover:scale-105 shadow-lg shadow-cyan-500/25' : 
                                'bg-gray-800 text-gray-500 cursor-not-allowed border border-gray-700'
                            }`
                        },
                            React.createElement('svg', { className: 'w-5 h-5', fill: 'currentColor', viewBox: '0 0 20 20' },
                                React.createElement('path', { fillRule: 'evenodd', d: 'M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z' })
                            ),
                            React.createElement('span', null, isProcessing ? 'Processing...' : 'Scan Document')
                        )
                    ),
                    
                    // Error Display
                    error && React.createElement('div', { className: 'bg-red-900/30 border border-red-500/50 rounded-xl p-4 text-red-200 backdrop-blur-sm' },
                        React.createElement('div', { className: 'flex items-center space-x-2' },
                            React.createElement('svg', { className: 'w-5 h-5 text-red-400', fill: 'currentColor', viewBox: '0 0 20 20' },
                                React.createElement('path', { fillRule: 'evenodd', d: 'M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z' })
                            ),
                            React.createElement('span', { className: 'font-medium' }, error)
                        )
                    )
                )
            ),
            
            // Results Panel
            activeTab === 'results' && ocrResult && React.createElement('div', { className: 'lg:col-span-2' },
                React.createElement('div', { className: 'space-y-4 md:space-y-6' },
                    // Results Header with Database Button
                    React.createElement('div', { className: 'glass-card rounded-2xl p-4 md:p-6' },
                        React.createElement('div', { className: 'flex items-center justify-between flex-wrap gap-3 mb-4' },
                            React.createElement('h3', { className: 'text-lg md:text-xl font-bold text-white' }, 'Scan Results'),
                            React.createElement('div', { className: 'flex items-center space-x-2 md:space-x-3' },
                                React.createElement('span', { 
                                    className: `status-badge ${ocrResult.confidence > 0.8 ? 'status-success' : 'status-warning'}`
                                }, 
                                    `${Math.round(ocrResult.confidence * 100)}% confidence`
                                ),
                                React.createElement('span', { className: 'status-badge status-info capitalize' },
                                    ocrResult.document_type.replace('_', ' ')
                                )
                            )
                        ),
                        React.createElement('div', { className: 'flex items-center justify-center' },
                            React.createElement('button', {
                                onClick: () => sendToDatabase(),
                                disabled: !settings.databaseEndpoint,
                                className: `px-6 py-3 rounded-xl font-semibold transition-all flex items-center space-x-2 ${
                                    settings.databaseEndpoint ? 
                                    'bg-gradient-to-r from-purple-500 to-purple-600 text-white hover:from-purple-600 hover:to-purple-700 hover:scale-105 shadow-lg shadow-purple-500/25' : 
                                    'bg-gray-800 text-gray-500 cursor-not-allowed border border-gray-700'
                                }`
                            },
                                React.createElement('svg', { className: 'w-5 h-5', fill: 'currentColor', viewBox: '0 0 20 20' },
                                    React.createElement('path', { d: 'M3 4a1 1 0 011-1h12a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1V4zM3 10a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H4a1 1 0 01-1-1v-6zM14 9a1 1 0 00-1 1v6a1 1 0 001 1h2a1 1 0 001-1v-6a1 1 0 00-1-1h-2z' })
                                ),
                                React.createElement('span', null, 
                                    copySuccess === 'database' ? '✅ Sent to Database!' : 
                                    settings.databaseEndpoint ? '🗄️ Send to Database' : 
                                    '🗄️ Database (Configure in Settings)'
                                )
                            )
                        )
                    ),
                    
                    // Formatted Text
                    React.createElement('div', { className: 'glass-card rounded-2xl p-4 md:p-6' },
                        React.createElement('div', { className: 'flex items-center justify-between mb-4' },
                            React.createElement('h4', { className: 'font-semibold text-gray-200 flex items-center space-x-2' },
                                React.createElement('span', null, '📝'),
                                React.createElement('span', null, 'Formatted Text')
                            ),
                            React.createElement('button', {
                                onClick: () => copyToClipboard(ocrResult.formatted_text, 'text'),
                                className: 'button-secondary px-3 py-2 rounded-lg text-cyan-400 hover:text-cyan-300 transition-all text-sm font-medium hover:scale-105'
                            }, 
                                copySuccess === 'text' ? '✅ Copied!' : '📋 Copy'
                            )
                        ),
                        React.createElement('div', { className: 'bg-black/50 border border-gray-700 rounded-xl p-4 max-h-48 md:max-h-64 overflow-y-auto scroll-smooth' },
                            React.createElement('pre', { className: 'text-gray-300 whitespace-pre-wrap text-sm md:text-base leading-relaxed' },
                                ocrResult.formatted_text
                            )
                        )
                    ),
                    
                    // Structured JSON
                    React.createElement('div', { className: 'glass-card rounded-2xl p-4 md:p-6' },
                        React.createElement('div', { className: 'flex items-center justify-between mb-4 flex-wrap gap-2' },
                            React.createElement('h4', { className: 'font-semibold text-gray-200 flex items-center space-x-2' },
                                React.createElement('span', null, '🔧'),
                                React.createElement('span', null, 'Structured Data')
                            ),
                            React.createElement('div', { className: 'flex space-x-2' },
                                React.createElement('button', {
                                    onClick: () => copyToClipboard(JSON.stringify(ocrResult.structured_data, null, 2), 'json'),
                                    className: 'button-secondary px-3 py-2 rounded-lg text-cyan-400 hover:text-cyan-300 transition-all text-sm font-medium hover:scale-105'
                                }, 
                                    copySuccess === 'json' ? '✅ Copied!' : '📋 JSON'
                                )
                            )
                        ),
                        React.createElement('div', { className: 'bg-black/50 border border-gray-700 rounded-xl p-4 max-h-48 md:max-h-64 overflow-y-auto scroll-smooth' },
                            React.createElement('pre', { className: 'text-gray-300 mono-font text-xs md:text-sm leading-relaxed' },
                                JSON.stringify(ocrResult.structured_data, null, 2)
                            )
                        )
                    )
                )
            ),
            
            // Preview Panel (Desktop)
            React.createElement('div', { className: 'hidden lg:block glass-card rounded-2xl p-6' },
                React.createElement('h3', { className: 'text-xl font-semibold text-white mb-4 flex items-center space-x-2' },
                    React.createElement('span', null, '👁️'),
                    React.createElement('span', null, 'Document Preview')
                ),
                imagePreview ? 
                    React.createElement('div', { className: 'space-y-4' },
                        React.createElement('div', { className: 'bg-black/30 rounded-xl p-4 border border-gray-700' },
                            React.createElement('img', {
                                src: imagePreview,
                                alt: 'Document preview',
                                className: 'w-full rounded-lg max-h-96 object-contain'
                            })
                        ),
                        imageFile && React.createElement('div', { className: 'text-sm text-gray-400 space-y-1' },
                            React.createElement('p', { className: 'truncate' }, `📄 ${imageFile.name}`),
                            React.createElement('p', null, `💾 ${(imageFile.size / 1024 / 1024).toFixed(2)} MB`),
                            React.createElement('p', null, `📐 ${imageFile.type}`)
                        )
                    ) :
                    React.createElement('div', { className: 'h-96 border-2 border-dashed border-gray-600 rounded-xl flex items-center justify-center' },
                        React.createElement('div', { className: 'text-center text-gray-400' },
                            React.createElement('div', { className: 'text-6xl mb-4 opacity-50' }, '👁️'),
                            React.createElement('p', { className: 'text-lg' }, 'Document preview'),
                            React.createElement('p', { className: 'text-sm' }, 'will appear here')
                        )
                    )
            )
        ),
        
        // Footer
        React.createElement('div', { className: 'mt-8 text-center text-gray-500 text-sm' },
            React.createElement('div', { className: 'glass-card rounded-xl p-4 inline-block' },
                'powered by ',
                React.createElement('a', { 
                    href: 'https://fractal.co.ke', 
                    className: 'text-cyan-400 hover:text-cyan-300 transition-colors font-medium',
                    target: '_blank',
                    rel: 'noopener noreferrer'
                }, 'fractal')
            )
        ),
        
        // Hidden file inputs
        React.createElement('input', {
            ref: fileInputRef,
            type: 'file',
            accept: 'image/*',
            onChange: handleFileSelect,
            className: 'hidden'
        }),
        React.createElement('input', {
            ref: cameraInputRef,
            type: 'file',
            accept: 'image/*',
            capture: 'environment',
            onChange: handleFileSelect,
            className: 'hidden'
        }),
        
        // Settings Modal
        showSettings && React.createElement('div', { className: 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4' },
            React.createElement('div', { className: 'glass-morphism rounded-2xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto' },
                React.createElement('div', { className: 'flex items-center justify-between mb-6' },
                    React.createElement('h3', { className: 'text-xl font-bold text-white flex items-center space-x-2' },
                        React.createElement('span', null, '⚙️'),
                        React.createElement('span', null, 'QScan Settings')
                    ),
                    React.createElement('button', {
                        onClick: () => setShowSettings(false),
                        className: 'text-gray-400 hover:text-white p-2 hover:bg-white/10 rounded-lg transition-all'
                    }, '✕')
                ),
                
                React.createElement('div', { className: 'space-y-5' },
                    // AI Provider Section
                    React.createElement('div', { className: 'space-y-4 p-4 bg-blue-900/20 rounded-xl border border-blue-500/30' },
                        React.createElement('div', { className: 'text-blue-400 text-sm font-medium flex items-center space-x-2' },
                            React.createElement('span', null, '🤖'),
                            React.createElement('span', null, 'AI Configuration')
                        ),
                        React.createElement('div', null,
                            React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'AI Provider'),
                            React.createElement('select', {
                                value: settings.provider,
                                onChange: (e) => setSettings(prev => ({ ...prev, provider: e.target.value })),
                                className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all'
                            },
                                React.createElement('option', { value: 'pollinations' }, '🆓 Pollinations (Free)'),
                                React.createElement('option', { value: 'custom' }, '🔧 Custom API')
                            )
                        ),
                        React.createElement('div', null,
                            React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'Model'),
                            React.createElement('select', {
                                value: settings.model,
                                onChange: (e) => setSettings(prev => ({ ...prev, model: e.target.value })),
                                className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all'
                            },
                                React.createElement('option', { value: 'openai' }, '🤖 OpenAI GPT-4'),
                                React.createElement('option', { value: 'gemini' }, '💎 Gemini Vision'),
                                React.createElement('option', { value: 'mistral' }, '🚀 Mistral Vision')
                            )
                        ),
                        settings.provider === 'custom' && React.createElement('div', { className: 'space-y-3' },
                            React.createElement('div', null,
                                React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'API Key'),
                                React.createElement('input', {
                                    type: 'password',
                                    value: settings.apiKey,
                                    onChange: (e) => setSettings(prev => ({ ...prev, apiKey: e.target.value })),
                                    className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all',
                                    placeholder: 'sk-...'
                                })
                            ),
                            React.createElement('div', null,
                                React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'Custom Endpoint'),
                                React.createElement('input', {
                                    type: 'url',
                                    value: settings.customEndpoint,
                                    onChange: (e) => setSettings(prev => ({ ...prev, customEndpoint: e.target.value })),
                                    className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all',
                                    placeholder: 'https://api.example.com/v1/chat/completions'
                                })
                            )
                        )
                    ),
                    
                    // Database Integration Section
                    React.createElement('div', { className: 'space-y-4 p-4 bg-purple-900/20 rounded-xl border border-purple-500/30' },
                        React.createElement('div', { className: 'text-purple-400 text-sm font-medium flex items-center space-x-2' },
                            React.createElement('span', null, '🗄️'),
                            React.createElement('span', null, 'Database Integration')
                        ),
                        React.createElement('div', null,
                            React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'Database API Endpoint'),
                            React.createElement('input', {
                                type: 'url',
                                value: settings.databaseEndpoint,
                                onChange: (e) => setSettings(prev => ({ ...prev, databaseEndpoint: e.target.value })),
                                className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all',
                                placeholder: 'https://your-api.com/documents'
                            }),
                            React.createElement('p', { className: 'text-xs text-gray-500 mt-1' }, 'API endpoint to send extracted data to your database')
                        ),
                        React.createElement('div', null,
                            React.createElement('label', { className: 'block text-sm font-medium text-gray-300 mb-2' }, 'Database API Key (Optional)'),
                            React.createElement('input', {
                                type: 'password',
                                value: settings.databaseApiKey,
                                onChange: (e) => setSettings(prev => ({ ...prev, databaseApiKey: e.target.value })),
                                className: 'w-full bg-black/50 border border-gray-600 rounded-xl px-4 py-3 text-white focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 transition-all',
                                placeholder: 'Bearer token for authentication'
                            })
                        ),
                        React.createElement('div', { className: 'flex items-center space-x-3' },
                            React.createElement('input', {
                                type: 'checkbox',
                                id: 'autoSend',
                                checked: settings.autoSendToDatabase,
                                onChange: (e) => setSettings(prev => ({ ...prev, autoSendToDatabase: e.target.checked })),
                                className: 'w-4 h-4 text-purple-600 bg-black/50 border-gray-600 rounded focus:ring-purple-500 focus:ring-2'
                            }),
                            React.createElement('label', { htmlFor: 'autoSend', className: 'text-sm text-gray-300' }, 'Auto-send to database after scanning')
                        ),
                        React.createElement('div', { className: 'text-xs text-gray-500 space-y-1' },
                            React.createElement('p', null, '• Data will be sent as JSON POST request'),
                            React.createElement('p', null, '• Includes structured data + metadata'),
                            React.createElement('p', null, '• Use the Database button in results to send manually')
                        )
                    ),
                    
                    React.createElement('button', {
                        onClick: () => setShowSettings(false),
                        className: 'w-full button-primary py-3 rounded-xl font-semibold text-white hover:scale-105 transition-all shadow-lg shadow-cyan-500/25'
                    }, '💾 Save Settings')
                )
            )
        ),

        // Capture Options Modal
        showCaptureOptions && React.createElement('div', { className: 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4' },
            React.createElement('div', { className: 'glass-morphism rounded-2xl p-6 w-full max-w-sm' },
                React.createElement('div', { className: 'flex items-center justify-between mb-6' },
                    React.createElement('h3', { className: 'text-xl font-bold text-white' }, 'Choose an option'),
                    React.createElement('button', {
                        onClick: () => setShowCaptureOptions(false),
                        className: 'text-gray-400 hover:text-white p-2 hover:bg-white/10 rounded-lg transition-all'
                    }, '✕')
                ),
                React.createElement('div', { className: 'grid grid-cols-1 md:grid-cols-2 gap-4' },
                    React.createElement('button', {
                        onClick: handleGallerySelect,
                        className: 'button-secondary px-4 py-3 rounded-xl mobile-button transition-all text-cyan-400 flex items-center justify-center space-x-2 hover:scale-105'
                    },
                        React.createElement('span', { className: 'font-medium' }, 'Upload from Gallery')
                    ),
                    React.createElement('button', {
                        onClick: handleCameraSelect,
                        className: 'holographic-border rounded-xl pulse-glow'
                    },
                        React.createElement('div', { className: 'bg-black px-4 py-3 rounded-xl mobile-button flex items-center justify-center space-x-2' },
                            React.createElement('span', { className: 'text-white font-semibold' }, 'Capture with Camera')
                        )
                    )
                )
            )
        )
    );
};

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(React.createElement(App));