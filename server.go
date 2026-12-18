package main

import (
	"encoding/json"
	"encoding/base64"
	"log"
	"net/http"
	"os"
	"sync"
	"time"
	"github.com/gorilla/websocket"
)

const (
	boardWidth = 100
	boardHeight = 100
	paletteSize = 16
	cooldown = 5 * time.Second
	sendBuffer = 256
	clearTime = 5 * time.Minute
	const maxArchive = 24
)

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r * http.Request) bool {return true},
}

type ClientMessage struct {
	Type string `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

type ServerMessage struct {
	Type string `json:"type"`
	Payload interface{} `json:"payload"`
}

type PlacePayload struct {
	X int `json:"x"`
	Y int `json:"y"`
	Colour int `json:"colour"`
}

func buildMsg(msgType string, payload interface{}) []byte {
	build, _ := json.Marshal(ServerMessage{Type: msgType, Payload: payload})
	return build
}

func cooldownMsg(d time.Duration) []byte {
	return buildMsg("cooldown", map[string]int64{"ms": d.Milliseconds()})
}

type Client struct {
	conn *websocket.Conn
	send chan []byte
	lastPlace time.Time
}

type Hub struct {
	mu sync.Mutex
	pixels []byte
	clients map[*Client]struct{}
	nextClear time.Time
}

type Archive struct {
	Data string `json:"data"`
	At int64 `json:"at"`
}

func newHub() *Hub {
	return &Hub{
		pixels: make([]byte, boardWidth* boardHeight),
		clients: make(map[*Client]struct{}),
		nextClear: time.Now().Add(clearTime),
	}
}

func (h *Hub) add(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()

	h.clients[c] = struct{}{}
	c.send <- buildMsg("snapshot", map[string]interface{} {
		"width": boardWidth,
		"height": boardHeight,
		"data": base64.StdEncoding.EncodeToString(h.pixels),
		"clearsInMs": time.Until(h.nextClear).Milliseconds(),
	})
}

func (h * Hub) remove(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.clients[c]; ok {
		delete(h.clients, c)

		close(c.send)
	}
}

func (h *Hub) sendTo(c *Client, msg []byte) {
	h.mu.Lock()

	defer h.mu.Unlock()

	if _, ok := h.clients[c]; !ok {
		return
	}

	select {
	case c.send <- msg:
	default:
		delete(h.clients, c)
		close(c.send)
	}
}

func (h* Hub) place(p PlacePayload) {
	msg := buildMsg("pixel", p)

	h.mu.Lock()
	defer h.mu.Unlock()
	h.pixels[p.Y*boardWidth + p.X] = byte(p.Colour)

	for c:= range h.clients {
		select {
		case c.send <- msg:
		default: 
			delete(h.clients, c)
			close(c.send)
		}
	}
}

func (h* Hub) clear() {
	h.mu.Lock()
	defer h.mu.Unlock()

	for i := range h.pixels {
		h.pixels[i] = 0
	}

	h.nextClear = time.Now().Add(clearTime)

	msg := buildMsg("clear", map[string]int64{"ms": clearTime.Milliseconds()})

	for c := range h.clients {
		select {
		case c.send <- msg:
		default:
			delete(h.clients, c)
			close(c.send)
		}
	}
}

func (h *Hub) clearLoop() {
	ticker := time.NewTicker(clearTime)
	defer ticker.Stop()
	for range ticker.C {
		h.clear()
	}
}

func (c *Client) writePump() {
	defer c.conn.Close()

	for msg := range c.send {
		c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))

		if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
			return
		}
	}
}

func (c *Client) readPump(h *Hub) {
	defer func() {
		h.remove(c)
		c.conn.Close()
	}()

	c.conn.SetReadLimit(512)

	for {
		_, data, err := c.conn.ReadMessage()

		if err != nil {
			return
		}

		var msg ClientMessage
		if json.Unmarshal(data, &msg) != nil || msg.Type != "place" {
			continue
		}

		var p PlacePayload
		if json.Unmarshal(msg.Payload, &p) != nil {
			continue
		}

		if p.X < 0 || p.X >= boardWidth || p.Y < 0 || p.Y >= boardHeight || p.Colour < 0 || p.Colour >= paletteSize {
			continue
		}

		if wait := time.Until(c.lastPlace.Add(cooldown)); wait > 0 {
			h.sendTo(c, cooldownMsg(wait))
			continue
		}

		c.lastPlace = time.Now()

		h.place(p)
		h.sendTo(c, cooldownMsg(cooldown))
	}
}

func serveSocket(h *Hub, w http.ResponseWriter, r *http.Request) {

	con, err := upgrader.Upgrade(w, r, nil)

	if err != nil {
		log.Println(err)
		return
	}

	c := &Client{conn: con, send: make(chan []byte, sendBuffer)}
	h.add(c)
	go c.writePump()
	c.readPump(h)
}

func main() {
	port := os.Getenv("PORT")

	if port == "" {
		port = "8080"
	}

	hub := newHub()
	go hub.clearLoop()

	http.HandleFunc("/ws", func(w http.ResponseWriter, r * http.Request) {
		serveSocket(hub, w, r)
	})

	log.Printf("Socket server listening on port %s", port)
	log.Fatal(http.ListenAndServe(":"+port, nil))
}

