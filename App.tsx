


import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Settings, ChartData, SMCAnalysisResult, BacktestResults, OptimizerSettings, OptimizationResults, ExecutedTrade, TradeSignal, Candle, OrderStatus } from './types';
import Controls from './components/Controls';
import ChartContainer from './components/ChartContainer';
import ResultsPanel from './components/ResultsPanel';
import { 
    fetchAllData, analyzeSMC, runBacktest, runOptimizer, 
    sendTelegramNotification, sendOrderToCoinEx, fetchCurrentPriceCoinEx,
    sendOrderToBinance, fetchCurrentPriceBinance, retry 
} from './services/smcService';
import { Time } from 'lightweight-charts';

const intervalToSeconds = (interval: string): number => {
    const value = parseInt(interval.slice(0, -1), 10);
    if (isNaN(value)) return 300; // Default if parsing fails
    const unit = interval.slice(-1);
    switch (unit) {
        case 'm': return value * 60;
        case 'h': return value * 60 * 60;
        case 'd': return value * 24 * 60 * 60;
        default: return 300; // Default to 5m for unknown units
    }
};

const getUTCOffset = (timezone: string): string => {
    try {
        if (timezone === 'Local') {
            const offset = -new Date().getTimezoneOffset();
            const sign = offset >= 0 ? '+' : '-';
            const hours = Math.floor(Math.abs(offset) / 60).toString().padStart(2, '0');
            const minutes = (Math.abs(offset) % 60).toString().padStart(2, '0');
            return `${sign}${hours}:${minutes}`;
        }
        const now = new Date();
        const formatter = new Intl.DateTimeFormat('en', { timeZone: timezone, timeZoneName: 'shortOffset' });
        const parts = formatter.formatToParts(now);
        const gmtPart = parts.find(part => part.type === 'timeZoneName');
        return gmtPart ? gmtPart.value.replace('GMT', '') : '';
    } catch (e) {
        console.error(`Could not get offset for ${timezone}`, e);
        return '';
    }
};

const formatSignalTimestamp = (unixTimestamp: any, timezone: string): string => {
    if (!unixTimestamp) return 'N/A';
    const date = new Date((unixTimestamp as number) * 1000);
    const options: Intl.DateTimeFormatOptions = {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    };
    if (timezone !== 'Local') {
        options.timeZone = timezone;
    }
    return new Intl.DateTimeFormat('sv-SE', options).format(date);
};


const DEFAULT_SETTINGS: Settings = {
    dataSource: 'binance',
    symbol: 'BTCUSDT.P',
    timeRange: '1M',
    useProxy: false,
    theme: 'dark',
    timezone: 'Asia/Tehran',
    htfInterval: '1h',
    mtfInterval: '15m',
    ltfInterval: '1m',
    htfSwingLookback: 5,
    ltfChochLookback: 3,
    discountZone: 0.5,
    useFvgFilter: true,
    useLiquiditySweepFilter: false,
    useConfluenceFilter: true,
    confluenceProximityPercent: 0.05,
    useMtfCandlestickFilter: false,
    mtfCandlestickPatterns: ['engulfing', 'hammer'],
    useLtfCandlestickFilter: false,
    ltfCandlestickPatterns: ['engulfing', 'hammer'],
    initialCapital: 200,
    orderSizePercent: 10,
    rrRatio: 2,
    commissionPercent: 0.03,
    filterByCommission: true,
    slType: 'fixed',
    fixedSlValue: 0.3,
    liveUpdateInterval: 30, // in seconds
    telegramEnabled: true,
    telegramToken: '8236486211:AAG3VE9kCsmysgH5tJlI_bPehwWRag4D_T0',
    telegramChatId: '@masaud1363',
    orderExecutionExchange: 'coinex',
    coinexAccessId: '44C11C48D9D2441C966D1115DB87690C',
    coinexSecretKey: '98EB3F0BB502D364CD9F9FB4513AD55FF57196C7502F6C63',
    useCoinExTestnet: false,
    binanceAccessId: '',
    binanceSecretKey: '',
    useBinanceTestnet: false,
};

const DEFAULT_OPTIMIZER_SETTINGS: OptimizerSettings = {
    htfSwingLookback: { enabled: false, start: 3, end: 10, step: 1 },
    ltfChochLookback: { enabled: false, start: 2, end: 7, step: 1 },
    discountZone: { enabled: false, start: 0.4, end: 0.7, step: 0.1 },
    rrRatio: { enabled: false, start: 2, end: 5, step: 0.5 },
    targetMetric: 'netProfitPercent',
};

const getTradeId = (trade: ExecutedTrade) => `${trade.signalTime}-${trade.type}-${trade.entryPrice.toFixed(5)}`;

const App: React.FC = () => {
    const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
    const [isLoading, setIsLoading] = useState(true);
    const [chartData, setChartData] = useState<ChartData | null>(null);
    const [analysisData, setAnalysisData] = useState<ChartData | null>(null); // New state for analysis
    const [analysisResult, setAnalysisResult] = useState<SMCAnalysisResult | null>(null);
    const [backtestResult, setBacktestResult] = useState<BacktestResults | null>(null);
    const [notification, setNotification] = useState<{ message: string, type: 'success' | 'error' } | null>(null);
    
    // Optimizer State
    const [isOptimizing, setIsOptimizing] = useState(false);
    const [optimizerSettings, setOptimizerSettings] = useState<OptimizerSettings>(DEFAULT_OPTIMIZER_SETTINGS);
    const [optimizerResults, setOptimizerResults] = useState<OptimizationResults | null>(null);

    // Replay specific state
    const [isReplayMode, setIsReplayMode] = useState(false);
    const [isWaitingForReplayStart, setIsWaitingForReplayStart] = useState(false);
    const [fullReplayData, setFullReplayData] = useState<ChartData | null>(null);
    const [fullResultsForReplay, setFullResultsForReplay] = useState<{ analysis: SMCAnalysisResult, backtest: BacktestResults } | null>(null);
    const [replayIndex, setReplayIndex] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);
    const [replaySpeedMultiplier, setReplaySpeedMultiplier] = useState(2);

    // Live Mode State
    const [isLiveMode, setIsLiveMode] = useState(false);
    const [liveResults, setLiveResults] = useState<BacktestResults | null>(null);
    const [processedSignalCount, setProcessedSignalCount] = useState<number | null>(null);
    const [orderStatuses, setOrderStatuses] = useState<OrderStatus[]>([]);

    // Collapsible UI State
    const [isControlsCollapsed, setIsControlsCollapsed] = useState(false);
    const [panelHeight, setPanelHeight] = useState(300);

    // Refs for Live Mode
    const processedTradeIds = useRef(new Set<string>());
    const liveUpdateInProgress = useRef(false);
    const lastLtfCandleTimeRef = useRef<Time | null>(null);


    useEffect(() => {
        if (settings.theme === 'dark') {
            document.documentElement.classList.add('dark');
        } else {
            document.documentElement.classList.remove('dark');
        }
    }, [settings.theme]);
    
    useEffect(() => {
        if (notification) {
            const timer = setTimeout(() => setNotification(null), 4000);
            return () => clearTimeout(timer);
        }
    }, [notification]);

    const showNotification = useCallback((message: string, type: 'success' | 'error') => {
        setNotification({ message, type });
    }, []);

    const handleSettingsChange = <K extends keyof Settings>(key: K, value: Settings[K]) => {
        setSettings(prev => ({ ...prev, [key]: value }));
    };

    const handleOptimizerSettingsChange = <K extends keyof OptimizerSettings>(key: K, value: OptimizerSettings[K]) => {
        setOptimizerSettings(prev => ({ ...prev, [key]: value }));
    };

    const runAnalysisAndBacktest = useCallback((data: ChartData, currentSettings: Settings) => {
        try {
            const analysis = analyzeSMC(data, currentSettings);
            const backtest = runBacktest(data.ltf, analysis.trades, currentSettings);
            setAnalysisResult(analysis);
            setBacktestResult(backtest);
            setOptimizerResults(null); // Clear optimizer results when a normal backtest is run
            return { analysis, backtest };
        } catch (error) {
            console.error("Error during analysis/backtest:", error);
            showNotification("An error occurred during strategy analysis.", "error");
            return null;
        }
    }, [showNotification]);

    const handleDataFetch = useCallback(async () => {
        setIsLoading(true);
        setIsReplayMode(false);
        if (isLiveMode) setIsLiveMode(false);

        try {
            const data = await fetchAllData(settings);
            if (!data.ltf.length) {
                showNotification("No data found for the LTF timeframe. Check symbol or date range.", "error");
                setChartData(null);
                setAnalysisData(null);
                setAnalysisResult(null);
                setBacktestResult(null);
            } else {
                 setChartData(data);
                 setAnalysisData(data); // Set data for analysis
                 runAnalysisAndBacktest(data, settings);
            }
        } catch (error) {
            console.error("Error fetching data:", error);
            showNotification("Failed to load chart data. Please check symbol and your connection.", "error");
        } finally {
            setIsLoading(false);
        }
    }, [settings, runAnalysisAndBacktest, isLiveMode, showNotification]);

    useEffect(() => {
        handleDataFetch();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    
    // Re-run analysis and backtest when relevant settings change, without re-fetching data
    useEffect(() => {
        if (!analysisData || isLoading || isReplayMode || isWaitingForReplayStart || isOptimizing || isLiveMode) {
            return;
        }

        // Debounce to avoid re-calculating on every keystroke
        const handler = setTimeout(() => {
            runAnalysisAndBacktest(analysisData, settings);
        }, 300);

        return () => {
            clearTimeout(handler);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        settings.htfSwingLookback, settings.ltfChochLookback, settings.discountZone,
        settings.useFvgFilter, settings.useLiquiditySweepFilter, settings.useConfluenceFilter,
        settings.confluenceProximityPercent, settings.initialCapital, settings.orderSizePercent, 
        settings.rrRatio, settings.commissionPercent, settings.filterByCommission, 
        settings.slType, settings.fixedSlValue,
        settings.useMtfCandlestickFilter, settings.mtfCandlestickPatterns,
        settings.useLtfCandlestickFilter, settings.ltfCandlestickPatterns,
        analysisData // Depend on analysisData
    ]);

    // --- Panel Resize Logic ---
    const handlePanelHeightChange = (newHeight: number) => {
        setPanelHeight(newHeight);
    };

    // --- Optimizer Logic ---
    const handleRunOptimizer = async () => {
        if (!chartData) {
            showNotification("Please fetch data before running the optimizer.", "error");
            return;
        }
        setIsOptimizing(true);
        setOptimizerResults(null);
        try {
            const results = await runOptimizer(chartData, settings, optimizerSettings);
            setOptimizerResults(results);
            if (results.bestRun) {
                showNotification(`Optimization complete! Best run found with ${results.bestRun.results.netProfitPercent.toFixed(2)}% profit.`, 'success');
            } else {
                showNotification("Optimization finished, but no profitable results found.", "success");
            }
        } catch (error: any) {
            console.error("Optimization failed:", error);
            showNotification(error.message || "An error occurred during optimization.", "error");
        } finally {
            setIsOptimizing(false);
        }
    };
    
    const handleApplyOptimizerSettings = (bestParams: Partial<Settings>) => {
        setSettings(prev => ({...prev, ...bestParams}));
        showNotification("Best settings have been applied.", "success");
    };

    // --- Telegram Logic ---
    const handleTestTelegram = async () => {
        if (!settings.telegramToken || !settings.telegramChatId) {
            showNotification("Please enter Bot Token and Chat ID.", "error");
            return;
        }
        const result = await sendTelegramNotification(
            "✅ Connection successful!",
            settings.telegramToken,
            settings.telegramChatId
        );

        if (result.success) {
            showNotification("Test message sent successfully to Telegram!", "success");
        } else {
            showNotification(`Telegram Error: ${result.description}`, "error");
        }
    };

    // --- Exchange Test Signal ---
    const handleSendTestSignal = async () => {
        if (!chartData || !chartData.ltf || chartData.ltf.length === 0) {
            showNotification("Chart data is not available. Please fetch data first.", "error");
            return;
        }

        const lastCandle = chartData.ltf[chartData.ltf.length - 1];
        const entryPrice = lastCandle.close;
        const riskPercent = 0.01; // 1% risk for the test signal
        const stopLoss = entryPrice * (1 - riskPercent);
        const takeProfit = entryPrice + (entryPrice - stopLoss) * settings.rrRatio;

        const fakeSignal: TradeSignal = {
            entryTime: lastCandle.time, entryPrice, stopLoss, takeProfit, type: 'Bullish',
        };

        const executeOn = settings.orderExecutionExchange;
        const orderId = `${Date.now()}-TEST-${settings.symbol}`;

        const sendOrderAndUpdateStatus = async (
            exchangeName: 'CoinEx' | 'Binance',
            orderFn: (signal: TradeSignal, settings: Settings, equity: number) => Promise<{ success: boolean, description?: string }>
        ) => {
            setOrderStatuses(prev => [...prev, {
                id: orderId, symbol: settings.symbol, type: fakeSignal.type,
                status: 'sending', message: `Sending test order to ${exchangeName}...`,
                timestamp: Date.now()
            }]);
            const result = await orderFn(fakeSignal, settings, settings.initialCapital);
            const successMsg = `Test order for ${settings.symbol} sent to ${exchangeName}.`;
            const placeholderMsg = `Placeholder test order for ${settings.symbol} sent to ${exchangeName}. Check console.`;
            const finalMsg = exchangeName === 'Binance' ? placeholderMsg : successMsg;
            if (result.success) {
                showNotification(finalMsg, 'success');
                setOrderStatuses(prev => prev.map(o => o.id === orderId ? { ...o, status: 'success', message: result.description || finalMsg } : o));
            } else {
                showNotification(`${exchangeName} Test Order Failed: ${result.description}`, 'error');
                setOrderStatuses(prev => prev.map(o => o.id === orderId ? { ...o, status: 'error', message: result.description || 'Unknown error' } : o));
            }
        };

        if (executeOn === 'coinex') {
            if (!settings.coinexAccessId || !settings.coinexSecretKey) {
                showNotification("Please enter CoinEx API keys.", "error"); return;
            }
            await sendOrderAndUpdateStatus('CoinEx', sendOrderToCoinEx);
        } else if (executeOn === 'binance') {
            if (!settings.binanceAccessId || !settings.binanceSecretKey) {
                showNotification("Please enter Binance API keys.", "error"); return;
            }
            await sendOrderAndUpdateStatus('Binance', sendOrderToBinance);
        } else {
             showNotification("Please select an exchange for order execution.", "error");
        }
    };


    // --- Live Mode Logic ---
    const handleFullDataRefresh = useCallback(async () => {
        if (liveUpdateInProgress.current) return;
        liveUpdateInProgress.current = true;
        console.log("Live Mode: Attempting to fetch fresh data for all timeframes...");
    
        const fetcher = async () => {
            try {
                return await fetchAllData(settings);
            } catch (error) {
                console.warn("Live data fetch attempt failed:", error);
                return null;
            }
        };
    
        try {
            const data = await retry(fetcher, 3, 2000);
    
            if (data) {
                if (data.ltf.length) {
                    setChartData(data); // Update visual chart
                    setAnalysisData(data); // IMPORTANT: Update analysis data to trigger analysis
                }
            } else {
                console.error("All live data refresh attempts failed.");
                showNotification("Live data refresh failed after multiple attempts. Check connection.", "error");
            }
        } finally {
            liveUpdateInProgress.current = false;
        }
    }, [settings, showNotification]);

    // Effect for Binance WebSocket
    useEffect(() => {
        if (!isLiveMode || settings.dataSource !== 'binance') return;
    
        const isFutures = settings.symbol.toUpperCase().endsWith('.P');
        const streamSymbol = settings.symbol.toLowerCase().replace('.p', '');
        const baseUrl = isFutures ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
        const wsUrl = `${baseUrl}/${streamSymbol}@kline_${settings.ltfInterval}`;
    
        let ws: WebSocket;
        const connect = () => {
            ws = new WebSocket(wsUrl);
            ws.onopen = () => console.log('Binance WebSocket connected');
            ws.onmessage = (event) => {
                const message = JSON.parse(event.data);
                const kline = message.k;

                const newCandle: Candle = {
                    time: (kline.t / 1000) as Time,
                    open: parseFloat(kline.o),
                    high: parseFloat(kline.h),
                    low: parseFloat(kline.l),
                    close: parseFloat(kline.c),
                };

                // Only update the visual chart data on tick
                setChartData(prevChartData => {
                    if (!prevChartData || !prevChartData.ltf || !prevChartData.ltf.length) return prevChartData;
                    const newLtf = [...prevChartData.ltf];
                    const lastCandle = newLtf[newLtf.length - 1];

                    if (lastCandle && lastCandle.time === newCandle.time) {
                        newLtf[newLtf.length - 1] = newCandle;
                    } else if (lastCandle && newCandle.time > lastCandle.time) {
                        newLtf.push(newCandle);
                    }
                    
                    return { ...prevChartData, ltf: newLtf };
                });

                if (kline.x) { // is closed?
                    const klineTime = (kline.t / 1000) as Time;
                    if (lastLtfCandleTimeRef.current !== klineTime) {
                        lastLtfCandleTimeRef.current = klineTime;
                        handleFullDataRefresh(); // This will trigger the analysis
                    }
                }
            };
            ws.onerror = (error) => console.error('Binance WebSocket error:', error);
            ws.onclose = () => { if (isLiveMode && settings.dataSource === 'binance') setTimeout(connect, 5000); };
        };
    
        connect();
        return () => { if (ws) { ws.onclose = null; ws.close(); } };
    }, [isLiveMode, settings.dataSource, settings.symbol, settings.ltfInterval, handleFullDataRefresh]);

    // Effect for CoinEx WebSocket
    useEffect(() => {
        if (!isLiveMode || settings.dataSource !== 'coinex') return;

        const wsUrl = 'wss://perpetual.coinex.com/';
        let ws: WebSocket;
        const connect = () => {
            ws = new WebSocket(wsUrl);
            ws.onopen = () => {
                console.log('CoinEx WebSocket connected');
                const marketSymbol = settings.symbol.toUpperCase().replace(/\.P$/, '');
                const intervalSeconds = intervalToSeconds(settings.ltfInterval);
                ws.send(JSON.stringify({ method: 'kline.subscribe', params: [marketSymbol, intervalSeconds], id: 1 }));
            };
            ws.onmessage = (event) => {
                const message = JSON.parse(event.data);
                if (message.method === 'kline.update' && message.params && Array.isArray(message.params[0])) {
                    const klineData = message.params[0];
                    const newCandle: Candle = {
                        time: Number(klineData[0]) as Time,
                        open: parseFloat(klineData[1]),
                        high: parseFloat(klineData[3]),
                        low: parseFloat(klineData[4]),
                        close: parseFloat(klineData[2]),
                    };
                    
                    // Only update the visual chart data on tick
                    setChartData(prevChartData => {
                        if (!prevChartData || !prevChartData.ltf || !prevChartData.ltf.length) return prevChartData;
                        
                        const newLtf = [...prevChartData.ltf];
                        const lastCandle = newLtf[newLtf.length - 1];

                        if (lastCandle && lastCandle.time === newCandle.time) {
                            newLtf[newLtf.length - 1] = newCandle;
                        } else if (lastCandle && newCandle.time > lastCandle.time) {
                            newLtf.push(newCandle);
                            // The arrival of a new candle means the previous one closed. Refresh all data.
                            if (lastLtfCandleTimeRef.current !== lastCandle.time) {
                                lastLtfCandleTimeRef.current = lastCandle.time;
                                handleFullDataRefresh(); // This will trigger the analysis
                            }
                        }
                        return { ...prevChartData, ltf: newLtf };
                    });
                } else if (message.error) {
                    console.error('CoinEx WebSocket error message:', message.error);
                }
            };
            ws.onerror = (error) => console.error('CoinEx WebSocket error:', error);
            ws.onclose = () => { if (isLiveMode && settings.dataSource === 'coinex') setTimeout(connect, 5000); };
        };
        connect();
        return () => { if (ws) { ws.onclose = null; ws.close(); } };
    }, [isLiveMode, settings.dataSource, settings.symbol, settings.ltfInterval, handleFullDataRefresh]);

    // Effect for polling-based sources
    useEffect(() => {
        if (!isLiveMode || settings.dataSource === 'binance' || settings.dataSource === 'coinex') return;
        
        handleFullDataRefresh(); // Run once immediately
        const intervalId = window.setInterval(handleFullDataRefresh, settings.liveUpdateInterval * 1000);
        return () => window.clearInterval(intervalId);
    }, [isLiveMode, settings.dataSource, settings.liveUpdateInterval, handleFullDataRefresh]);


    // Central useEffect for ALL live analysis, signal detection, and notifications
    useEffect(() => {
        if (!isLiveMode || !analysisData) {
            return;
        }

        const newAnalysis = analyzeSMC(analysisData, settings);
        setAnalysisResult(newAnalysis); // Update drawings on chart

        const liveStartingEquity = liveResults?.finalEquity ?? backtestResult?.finalEquity ?? settings.initialCapital;
        const updatedLiveResults = runBacktest(analysisData.ltf, newAnalysis.trades, settings, liveStartingEquity);
        const updatedTrades = updatedLiveResults.trades;

        const processNewTrade = async (tradeToProcess: ExecutedTrade): Promise<boolean> => {
            const originalSignal = newAnalysis.trades.find(s => s.entryTime === tradeToProcess.signalTime);
            if (!originalSignal) return false;
            
            // Stale signal check: Ensure the signal is recent and not a historical artifact.
            const signalTime = originalSignal.entryTime as number;
            const nowInSeconds = Date.now() / 1000;
            const ltfIntervalSeconds = intervalToSeconds(settings.ltfInterval);

            if (nowInSeconds - signalTime > 5 * ltfIntervalSeconds) {
                console.warn(`[Live Mode] Ignoring stale signal detected. Event time: ${formatSignalTimestamp(signalTime, 'UTC')}, Current time: ${formatSignalTimestamp(nowInSeconds, 'UTC')}`);
                return false;
            }

            let priceAdjustedSignal = { ...originalSignal };
            let notificationMessageAddon = '';
            const executeOn = settings.orderExecutionExchange;

            if (executeOn !== 'none' && executeOn !== settings.dataSource) {
                let fetchPrice: ((symbol: string, useProxy: boolean) => Promise<number | null>) | undefined;
                let exchangeName: string | undefined;

                if (executeOn === 'coinex') { fetchPrice = fetchCurrentPriceCoinEx; exchangeName = 'CoinEx'; } 
                else if (executeOn === 'binance') { fetchPrice = fetchCurrentPriceBinance; exchangeName = 'Binance'; }

                if (fetchPrice && exchangeName) {
                    const fetcher = () => fetchPrice!(settings.symbol, settings.useProxy);
                    const destPrice = await retry(fetcher, 3, 500);
                    const lastCandle = analysisData.ltf[analysisData.ltf.length - 1];
                    if (destPrice && lastCandle) {
                        const priceOffset = destPrice - lastCandle.close;
                        priceAdjustedSignal.entryPrice += priceOffset;
                        priceAdjustedSignal.stopLoss += priceOffset;
                        priceAdjustedSignal.takeProfit += priceOffset;
                        notificationMessageAddon = `\n(Prices adjusted for ${exchangeName})`;
                        showNotification(`Signal prices adjusted for ${exchangeName}. Offset: ${priceOffset.toFixed(4)}`, 'success');
                    } else {
                        notificationMessageAddon = `\n(WARNING: Could not adjust for ${exchangeName} price)`;
                        showNotification(`Could not fetch ${exchangeName} price to adjust signal after 3 attempts.`, 'error');
                    }
                }
            }

            showNotification(`New ${priceAdjustedSignal.type} signal detected!`, 'success');

            if (settings.telegramEnabled && settings.telegramToken && settings.telegramChatId) {
                const dataSourceName = settings.dataSource.charAt(0).toUpperCase() + settings.dataSource.slice(1);
                let destinationName = dataSourceName;
                if (executeOn === 'coinex') destinationName = 'CoinEx';
                if (executeOn === 'binance') destinationName = 'Binance';
                const sourceAndDest = dataSourceName === destinationName ? dataSourceName : `${dataSourceName} -> ${destinationName}`;
                const slPercent = (Math.abs(priceAdjustedSignal.entryPrice - priceAdjustedSignal.stopLoss) / priceAdjustedSignal.entryPrice) * 100;
                const tpPercent = (Math.abs(priceAdjustedSignal.takeProfit - priceAdjustedSignal.entryPrice) / priceAdjustedSignal.entryPrice) * 100;
                const leverage = tradeToProcess?.leverage > 0 ? `${Math.ceil(tradeToProcess.leverage)}x` : 'N/A';
                
                const signalTimeFormatted = formatSignalTimestamp(priceAdjustedSignal.entryTime, settings.timezone);
                const notificationTimeFormatted = formatSignalTimestamp(Date.now() / 1000, settings.timezone);
                const timezoneOffset = getUTCOffset(settings.timezone);
                const timezoneLabel = timezoneOffset ? `UTC${timezoneOffset}` : 'Local';

                const message = [
                    `<b>🔔 New Signal 🔔</b>`, ``,
                    `<b>Symbol:</b> <code>${settings.symbol}</code>`,
                    `<b>Source:</b> <code>${sourceAndDest}</code>`,
                    `<b>Timeframe:</b> <code>${settings.ltfInterval}</code>`,
                    `----------------------------------------`,
                    `<b>Direction:</b> ${priceAdjustedSignal.type === 'Bullish' ? '🟢 LONG (BUY)' : '🔴 SHORT (SELL)'}`,
                    `<b>Leverage:</b> <code>${leverage}</code>`,
                    `<b>Entry:</b> <code>${priceAdjustedSignal.entryPrice.toFixed(4)}</code>`,
                    `<b>Stop Loss:</b> <code>${priceAdjustedSignal.stopLoss.toFixed(4)}</code> (${slPercent.toFixed(2)}%)`,
                    `<b>Take Profit:</b> <code>${priceAdjustedSignal.takeProfit.toFixed(4)}</code> (${tpPercent.toFixed(2)}%)`,
                    `----------------------------------------`,
                    `<b>Event Time (Candle Close)</b> - ${timezoneLabel}`, `<code>${signalTimeFormatted}</code>`, ``,
                    `<b>Alert Time (Notification Sent)</b> - ${timezoneLabel}`, `<code>${notificationTimeFormatted}</code>`, ``,
                    notificationMessageAddon ? `<i>${notificationMessageAddon.trim()}</i>` : '',
                    `<i><b>Note:</b> "Event Time" is when the market candle closed, triggering the signal. "Alert Time" is when this notification was sent. The system is operating correctly and signals are sent instantly.</i>`
                ].filter(line => line !== '').join('\n');

                sendTelegramNotification(message, settings.telegramToken, settings.telegramChatId, true).then(result => {
                    if (!result.success) showNotification(`Telegram failed: ${result.description}`, 'error');
                });
            }

            if (executeOn !== 'none') {
                const orderId = `${Date.now()}-${priceAdjustedSignal.entryTime}-${settings.symbol}`;
                const currentEquity = tradeToProcess.equity || settings.initialCapital;
                let sendOrder: ((signal: TradeSignal, settings: Settings, equity: number) => Promise<{success: boolean, description?: string}>) | undefined;
                let exchangeName: string | undefined;

                if (executeOn === 'coinex') { sendOrder = sendOrderToCoinEx; exchangeName = 'CoinEx'; } 
                else if (executeOn === 'binance') { sendOrder = sendOrderToBinance; exchangeName = 'Binance'; }

                if (sendOrder && exchangeName) {
                    setOrderStatuses(prev => [...prev, { id: orderId, symbol: settings.symbol, type: priceAdjustedSignal.type, status: 'sending', message: `Sending ${priceAdjustedSignal.type} order to ${exchangeName}...`, timestamp: Date.now() }]);
                    sendOrder(priceAdjustedSignal, settings, currentEquity).then(result => {
                        const successMsg = `Order for ${settings.symbol} sent to ${exchangeName}.`;
                        const placeholderMsg = `Placeholder order for ${settings.symbol} sent to ${exchangeName}. Check console.`;
                        const finalMsg = exchangeName === 'Binance' ? placeholderMsg : successMsg;
                        if (result.success) {
                            setOrderStatuses(prev => prev.map(o => o.id === orderId ? { ...o, status: 'success', message: result.description || finalMsg } : o));
                        } else {
                            showNotification(`${exchangeName} Order Failed: ${result.description}`, 'error');
                            setOrderStatuses(prev => prev.map(o => o.id === orderId ? { ...o, status: 'error', message: result.description || 'Unknown error' } : o));
                        }
                    });
                }
            }
            return true;
        };
        
        const newExecutedTrades = updatedTrades.filter(ut => {
            if (!ut.entryTime) return false;
            const tradeId = getTradeId(ut);
            return !processedTradeIds.current.has(tradeId);
        });

        if (newExecutedTrades.length > 0) {
            for (const newTrade of newExecutedTrades) {
                processNewTrade(newTrade).then(wasProcessed => {
                    if (wasProcessed) {
                        const tradeId = getTradeId(newTrade);
                        processedTradeIds.current.add(tradeId);
                    }
                });
            }
        }
        
        const previouslyOpenTrade = liveResults?.trades.find(t => t.outcome === 'Open');
        if (previouslyOpenTrade) {
            const correspondingUpdatedTrade = updatedTrades.find(t => t.signalTime === previouslyOpenTrade.signalTime);
            if (correspondingUpdatedTrade && correspondingUpdatedTrade.outcome !== 'Open') {
                 showNotification(`Position closed. Outcome: ${correspondingUpdatedTrade.outcome}. PnL: $${correspondingUpdatedTrade.pnl.toFixed(2)}`, 'success');
            }
        }
        
        setLiveResults(updatedLiveResults);
        setProcessedSignalCount(newAnalysis.trades.length);

    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isLiveMode, analysisData, settings, backtestResult, liveResults, showNotification]);


    const handleToggleLiveMode = useCallback(() => {
        if (isLiveMode) {
            setIsLiveMode(false);
            setLiveResults(null);
            setProcessedSignalCount(null);
            lastLtfCandleTimeRef.current = null;
            processedTradeIds.current.clear();
            showNotification("Live mode stopped.", "success");
        } else {
            if (!chartData || !analysisResult || !backtestResult) {
                showNotification("Please run an initial backtest before starting live mode.", "error");
                return;
            }
            if (chartData.ltf.length > 0) {
                lastLtfCandleTimeRef.current = chartData.ltf[chartData.ltf.length - 1].time;
            }
            // Initialize processed trades set with all historical trades
            processedTradeIds.current.clear();
            backtestResult.trades.forEach(trade => {
                if (trade.entryTime) {
                    processedTradeIds.current.add(getTradeId(trade));
                }
            });

            setIsLiveMode(true);
            setAnalysisData(chartData);
            setProcessedSignalCount(analysisResult.trades.length);
            setLiveResults(backtestResult); // Initialize with the full backtest result
            showNotification(`Live mode started.`, "success");
        }
    }, [isLiveMode, chartData, backtestResult, showNotification, analysisResult]);


    // --- Replay Mode Logic ---

    const handleStartReplay = () => {
        if (!chartData || !analysisResult || !backtestResult) {
            showNotification("Run a backtest before starting replay.", "error");
            return;
        }
        if (isLiveMode) setIsLiveMode(false);
        setFullReplayData(chartData);
        setFullResultsForReplay({ analysis: analysisResult, backtest: backtestResult });
        setIsWaitingForReplayStart(true);
        setIsReplayMode(false);
        setIsPlaying(false);
        setAnalysisResult(null);
        setBacktestResult(null);
        setChartData(chartData); // Keep showing the full chart while waiting for click
        showNotification("Click on the chart to select a starting point for replay.", "success");
    };
    
    const handleReplayStartClick = useCallback((time: Time) => {
        setIsWaitingForReplayStart(false);
        if (!fullReplayData) return;
        
        const startIndex = fullReplayData.ltf.findIndex(c => c.time >= time);
        const buffer = 10;
        const finalStartIndex = Math.max(startIndex, buffer);

        if (finalStartIndex > -1 && finalStartIndex < fullReplayData.ltf.length) {
            setReplayIndex(finalStartIndex);
            setIsReplayMode(true);
        } else {
            showNotification("Invalid start point. Please select a point earlier in the chart.", "error");
            if (fullResultsForReplay) {
                setAnalysisResult(fullResultsForReplay.analysis);
                setBacktestResult(fullResultsForReplay.backtest);
            }
        }
    }, [fullReplayData, fullResultsForReplay, showNotification]);
    
    const exitReplay = () => {
        setIsReplayMode(false);
        setIsPlaying(false);
        if (fullReplayData && fullResultsForReplay) {
            setChartData(fullReplayData);
            setAnalysisData(fullReplayData);
            setAnalysisResult(fullResultsForReplay.analysis);
            setBacktestResult(fullResultsForReplay.backtest);
        }
        setFullReplayData(null);
        setFullResultsForReplay(null);
        setReplayIndex(0);
    };

    const handleNextCandle = useCallback(() => {
        setReplayIndex(currentIndex => {
            if (fullReplayData && currentIndex < fullReplayData.ltf.length - 1) {
                return currentIndex + 1;
            }
    
            setIsPlaying(false);
            if (fullReplayData && fullResultsForReplay) {
                setChartData(fullReplayData);
                setAnalysisData(fullReplayData);
                setAnalysisResult(fullResultsForReplay.analysis);
                setBacktestResult(fullResultsForReplay.backtest);
                showNotification("Replay finished.", "success");
            }
            return currentIndex;
        });
    }, [fullReplayData, fullResultsForReplay, showNotification]);

    const togglePlayPause = () => setIsPlaying(prev => !prev);
    const handleSpeedChange = (multiplier: number) => setReplaySpeedMultiplier(multiplier);
    const handleJumpToCandle = (index: number) => {
        if (fullReplayData && index >= 0 && index < fullReplayData.ltf.length) {
            setReplayIndex(index);
        } else {
            showNotification("Invalid candle number.", "error");
        }
    };
    
    useEffect(() => {
        if (isPlaying && isReplayMode) {
            const baseInterval = 1000;
            const interval = window.setInterval(() => handleNextCandle(), baseInterval / replaySpeedMultiplier);
            return () => window.clearInterval(interval);
        }
    }, [isPlaying, isReplayMode, replaySpeedMultiplier, handleNextCandle]);

    useEffect(() => {
        if (isReplayMode && fullReplayData && fullResultsForReplay) {
            const currentCandle = fullReplayData.ltf[replayIndex];
            if (!currentCandle) return;
            
            const currentLtfTime = currentCandle.time;

            const slicedData: ChartData = {
                ltf: fullReplayData.ltf.slice(0, replayIndex + 1),
                mtf: fullReplayData.mtf.filter(c => c.time <= currentLtfTime),
                htf: fullReplayData.htf.filter(c => c.time <= currentLtfTime),
            };
            setChartData(slicedData);
            setAnalysisData(slicedData);

            const visibleDrawings = fullResultsForReplay.analysis.drawings.filter(d => {
                const drawingTime = d.type === 'POI' ? d.data.startTime : d.data.time;
                return (drawingTime as number) <= (currentLtfTime as number);
            });

            const visibleTrades = fullResultsForReplay.backtest.trades
                .filter(trade => (trade.signalTime as number) <= (currentLtfTime as number))
                .map((trade): ExecutedTrade => {
                    const newTrade: ExecutedTrade = { ...trade };
                    if (newTrade.entryTime && (newTrade.entryTime as number) > (currentLtfTime as number)) {
                        newTrade.entryTime = null;
                        newTrade.exitTime = null;
                        newTrade.exitPrice = null;
                        newTrade.outcome = 'Open';
                        newTrade.pnl = 0;
                        newTrade.returnOnEquityPercent = 0;
                    }
                    if (newTrade.exitTime && (newTrade.exitTime as number) > (currentLtfTime as number)) {
                        newTrade.exitTime = null;
                        newTrade.exitPrice = null;
                        newTrade.outcome = 'Open';
                        newTrade.pnl = 0;
                        newTrade.returnOnEquityPercent = 0;
                    }
                    return newTrade;
                });
            
            setAnalysisResult({ drawings: visibleDrawings, trades: [] }); // We only need drawings here
            setBacktestResult({ ...fullResultsForReplay.backtest, trades: visibleTrades });
        }
    }, [isReplayMode, replayIndex, fullReplayData, fullResultsForReplay]);

    const activeChartData = chartData;
    const activeAnalysisResult = analysisResult || { trades: [], drawings: [] };
    const activeBacktestResult = isReplayMode ? backtestResult : (isLiveMode ? liveResults : backtestResult);

    const activeTrades = activeBacktestResult?.trades ?? [];

    return (
        <div className="flex flex-col h-screen overflow-hidden">
            {notification && (
                <div className={`fixed top-5 right-5 z-50 px-4 py-2 rounded-md text-white ${notification.type === 'success' ? 'bg-green-500' : 'bg-red-500'}`}>
                    {notification.message}
                </div>
            )}
            <div className={`flex-shrink-0 transition-all duration-300 ease-in-out ${isControlsCollapsed ? 'max-h-12 overflow-hidden' : 'max-h-[60vh] overflow-y-auto'}`}>
                <Controls
                    settings={settings}
                    optimizerSettings={optimizerSettings}
                    onSettingsChange={handleSettingsChange}
                    onOptimizerSettingsChange={handleOptimizerSettingsChange}
                    onRun={handleDataFetch}
                    onStartReplay={handleStartReplay}
                    onToggleLiveMode={handleToggleLiveMode}
                    onRunOptimizer={handleRunOptimizer}
                    onTestTelegram={handleTestTelegram}
                    onSendTestSignal={handleSendTestSignal}
                    isLoading={isLoading}
                    isReplayActive={isReplayMode || isWaitingForReplayStart}
                    isLiveMode={isLiveMode}
                    isOptimizing={isOptimizing}
                />
            </div>
            <div className="absolute top-0 left-1/2 -translate-x-1/2 mt-1 z-10">
                 <button onClick={() => setIsControlsCollapsed(!isControlsCollapsed)} className="p-2 bg-content-light dark:bg-content rounded-full hover:bg-gray-300 dark:hover:bg-gray-700" title={isControlsCollapsed ? 'Show Settings' : 'Hide Settings'}>
                    <svg className={`w-4 h-4 transition-transform duration-300 ${isControlsCollapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 15l7-7 7 7"></path></svg>
                </button>
            </div>
            <div className="flex-grow flex flex-col min-h-0">
                <div className="flex-grow min-h-0">
                    <ChartContainer
                        settings={settings}
                        candleData={activeChartData?.ltf ?? []}
                        trades={activeTrades}
                        drawings={activeAnalysisResult.drawings}
                        onReplayStartClick={handleReplayStartClick}
                        isReplayMode={isReplayMode}
                        isWaitingForReplayStart={isWaitingForReplayStart}
                        isPlaying={isPlaying}
                        replaySpeedMultiplier={replaySpeedMultiplier}
                        onPlayPause={togglePlayPause}
                        onNext={handleNextCandle}
                        onExitReplay={exitReplay}
                        onSpeedChange={handleSpeedChange}
                        onJumpTo={handleJumpToCandle}
                        replayIndex={replayIndex}
                        totalReplayCandles={fullReplayData?.ltf.length ?? 0}
                    />
                </div>
                <div style={{ height: `${panelHeight}px` }}>
                     <ResultsPanel 
                        results={activeBacktestResult}
                        optimizerResults={optimizerResults}
                        settings={settings}
                        orderStatuses={orderStatuses}
                        onHeightChange={handlePanelHeightChange}
                        onApplySettings={handleApplyOptimizerSettings}
                        isOptimizing={isOptimizing}
                    />
                </div>
            </div>
        </div>
    );
};

export default App;