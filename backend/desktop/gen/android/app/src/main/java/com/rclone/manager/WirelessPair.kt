package com.rclone.manager

import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager

/** QR grants exactly one session. No DNS, installed CAs or persistent credentials. */
internal class WirelessPair private constructor(
  val address: InetAddress, val port: Int, private val pin: String, val secret: String
) {
  companion object {
    fun parse(text: String, usb: Boolean = false): WirelessPair {
      val fields = text.split('|')
      require(fields.size == 5 && fields[0] == "RFILE1")
      val parts = fields[1].split('.')
      require(parts.size == 4 && parts.all { it.toIntOrNull() in 0..255 && it.toInt().toString() == it })
      val address = InetAddress.getByAddress(parts.map { it.toInt().toByte() }.toByteArray())
      require(if (usb) fields[1] == "127.0.0.1" else address.isSiteLocalAddress)
      val port = fields[2].toInt()
      require(port in 1024..65535 && fields[3].matches(Regex("[a-f0-9]{64}")))
      require(fields[4].matches(Regex("[A-Za-z0-9_-]{32}")))
      return WirelessPair(address, port, fields[3], fields[4])
    }
  }

  fun connect(): SSLSocket {
    val trust = object : X509TrustManager {
      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
      override fun checkClientTrusted(chain: Array<X509Certificate>, auth: String) = throw CertificateException()
      override fun checkServerTrusted(chain: Array<X509Certificate>, auth: String) {
        val leaf = chain.singleOrNull() ?: throw CertificateException()
        val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
        if (digest.joinToString("") { "%02x".format(it) } != pin) throw CertificateException()
      }
    }
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val raw = Socket()
    try {
      raw.connect(InetSocketAddress(address,port), 8000)
      raw.soTimeout = 20000
      raw.tcpNoDelay = true
      return (tls.socketFactory.createSocket(raw, address.hostAddress, port, true) as SSLSocket)
        .apply { startHandshake() }
    } catch (e: Exception) {
      raw.close()
      throw e
    }
  }
}
