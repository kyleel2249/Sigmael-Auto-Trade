package com.scalper.bot.data

import com.scalper.bot.BuildConfig

/** No backend is hosted: the URL is empty, so market data and orders go from this phone to Bitget. */
object BackendConfig {
    val baseUrl: String get() = BuildConfig.BACKEND_BASE_URL.trim().trimEnd('/')
    val isConfigured: Boolean get() = baseUrl.startsWith("https://")
}
